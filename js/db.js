// 端末内の保存（IndexedDB）
(function (g) {
  'use strict';

  const STORES = ['attempts', 'sets', 'review', 'flags', 'meta'];

  class A2DB {
    constructor(name) { this.name = name; this.db = null; }

    open() {
      return new Promise((resolve, reject) => {
        const req = indexedDB.open(this.name, 1);
        req.onupgradeneeded = () => {
          const d = req.result;
          const a = d.createObjectStore('attempts', { keyPath: 'id', autoIncrement: true });
          a.createIndex('qid', 'qid');
          d.createObjectStore('sets', { keyPath: 'id' });
          d.createObjectStore('review', { keyPath: 'qid' });
          d.createObjectStore('flags', { keyPath: 'qid' });
          d.createObjectStore('meta', { keyPath: 'key' });
        };
        req.onsuccess = () => { this.db = req.result; resolve(this); };
        req.onerror = () => reject(req.error);
      });
    }

    // stores に対して1つのトランザクションで fn を実行し、完了を待つ
    run(stores, mode, fn) {
      return new Promise((resolve, reject) => {
        const tx = this.db.transaction(stores, mode);
        let result;
        const r = fn(tx);
        if (r && 'onsuccess' in r) r.onsuccess = () => { result = r.result; };
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('保存が中止されました'));
      });
    }

    get(store, key) { return this.run(store, 'readonly', tx => tx.objectStore(store).get(key)); }
    getAll(store) { return this.run(store, 'readonly', tx => tx.objectStore(store).getAll()); }
    put(store, value) { return this.run(store, 'readwrite', tx => tx.objectStore(store).put(value)); }
    delete(store, key) { return this.run(store, 'readwrite', tx => tx.objectStore(store).delete(key)); }
    countAttempts(qid) {
      return this.run('attempts', 'readonly', tx => tx.objectStore('attempts').index('qid').count(qid));
    }

    async getMeta(key) {
      const m = await this.get('meta', key);
      return m ? m.value : undefined;
    }
    setMeta(key, value) { return this.put('meta', { key, value }); }

    // 1問の解答を、記録・セットの進み具合・復習キューまとめて保存する。戻り値は記録のキー
    recordAnswer(attempt, set, reviewUpdate, finished) {
      return this.run(['attempts', 'sets', 'review', 'meta'], 'readwrite', tx => {
        const req = tx.objectStore('attempts').add(attempt);
        tx.objectStore('sets').put(set);
        if (reviewUpdate.action === 'put') tx.objectStore('review').put(reviewUpdate.entry);
        if (reviewUpdate.action === 'delete') tx.objectStore('review').delete(reviewUpdate.qid);
        if (finished) tx.objectStore('meta').delete('activeSetId');
        return req;
      });
    }

    // 保存済みの解答記録を fn で書き換える（原因タグ・一言メモ）
    patchAttempt(id, fn) {
      return this.run('attempts', 'readwrite', tx => {
        const st = tx.objectStore('attempts');
        const req = st.get(id);
        req.onsuccess = () => { if (req.result) st.put(fn(req.result)); };
      });
    }

    // 午後ミニを始める：セットを保存し、途中の午後ミニとして印を付ける
    startOutput(set) {
      return this.run(['sets', 'meta'], 'readwrite', tx => {
        tx.objectStore('sets').put(set);
        tx.objectStore('meta').put({ key: 'activeOutputId', value: set.id });
      });
    }

    // 午後ミニの進み具合を保存する。終わったら途中の印を外す
    saveOutput(set, finished) {
      return this.run(['sets', 'meta'], 'readwrite', tx => {
        tx.objectStore('sets').put(set);
        if (finished) tx.objectStore('meta').delete('activeOutputId');
      });
    }

    // 段0（字句）を始める／進み具合を保存する。途中の印は午後ミニとは別の activeLexId
    startLex(set) {
      return this.run(['sets', 'meta'], 'readwrite', tx => {
        tx.objectStore('sets').put(set);
        tx.objectStore('meta').put({ key: 'activeLexId', value: set.id });
      });
    }

    saveLex(set, finished) {
      return this.run(['sets', 'meta'], 'readwrite', tx => {
        tx.objectStore('sets').put(set);
        if (finished) tx.objectStore('meta').delete('activeLexId');
      });
    }

    startSet(set, previousToAbandon) {
      return this.run(['sets', 'meta'], 'readwrite', tx => {
        if (previousToAbandon) tx.objectStore('sets').put(previousToAbandon);
        tx.objectStore('sets').put(set);
        tx.objectStore('meta').put({ key: 'activeSetId', value: set.id });
      });
    }

    // 模試を始める：セットを保存し、途中の模試として印を付ける
    startMock(set) {
      return this.run(['sets', 'meta'], 'readwrite', tx => {
        tx.objectStore('sets').put(set);
        tx.objectStore('meta').put({ key: 'activeMockId', value: set.id });
      });
    }

    // 模試の採点結果を、記録・セット・復習キューまとめて保存する
    finishMock(set, attempts, reviewUpdates) {
      return this.run(['attempts', 'sets', 'review', 'meta'], 'readwrite', tx => {
        const at = tx.objectStore('attempts');
        attempts.forEach(a => at.add(a));
        tx.objectStore('sets').put(set);
        const rv = tx.objectStore('review');
        reviewUpdates.forEach(u => {
          if (u.action === 'put') rv.put(u.entry);
          if (u.action === 'delete') rv.delete(u.qid);
        });
        tx.objectStore('meta').delete('activeMockId');
      });
    }

    async exportAll() {
      const data = {};
      for (const s of STORES) data[s] = await this.getAll(s);
      return data;
    }

    replaceAll(data) {
      return this.run(STORES, 'readwrite', tx => {
        for (const s of STORES) {
          const st = tx.objectStore(s);
          st.clear();
          for (const v of (data[s] || [])) st.put(v);
        }
      });
    }
  }

  A2DB.STORES = STORES;
  g.A2DB = A2DB;
})(window);
