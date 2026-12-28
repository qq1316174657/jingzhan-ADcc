'use strict';
// Thin DB layer over CloudBase document DB (@cloudbase/node-sdk), with an
// in-memory implementation for local tests (COMMUNITY_DB=memory). Production
// never silently falls back to memory: if the SDK is missing it throws.
const config = require('./config');

// ops_state: DB-backed rate buckets (C12) + fetch sweep lock/cooldown (C42).
// Deploy precondition: create this collection once in the CloudBase console.
const COLLECTIONS = ['announcements', 'stations', 'activities', 'submissions', 'reviews', 'register_clicks', 'ops_state', 'stationpacks'];

function makeMemoryDb() {
  const store = {};
  COLLECTIONS.forEach((c) => { store[c] = new Map(); });
  let seq = 0;
  function match(doc, where) {
    return Object.entries(where || {}).every(([k, v]) => {
      if (k === '$or') return Array.isArray(v) && v.some((w) => match(doc, w));
      if (k === '$and') return Array.isArray(v) && v.every((w) => match(doc, w));
      if (k.startsWith('$')) throw new Error('invalid_where_operator:' + k);
      if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
        const ops = Object.keys(v);
        if (ops.some((op) => op.startsWith('$'))) {
          // C34/C40: only allowlisted operators, combined (never overwritten).
          for (const op of ops) {
            if (!['$gt', '$gte', '$lt', '$lte', '$in', '$exists', '$ne'].includes(op)) {
              throw new Error('invalid_where_operator:' + op);
            }
          }
          if ('$gt' in v && !(doc[k] > v.$gt)) return false;
          if ('$gte' in v && !(doc[k] >= v.$gte)) return false;
          if ('$lt' in v && !(doc[k] < v.$lt)) return false;
          if ('$lte' in v && !(doc[k] <= v.$lte)) return false;
          if ('$exists' in v && ((k in doc && doc[k] !== undefined) !== !!v.$exists)) return false;
          if ('$in' in v && !v.$in.includes(doc[k])) return false;
          if ('$ne' in v && doc[k] === v.$ne) return false;
          return true;
        }
      }
      return doc[k] === v;
    });
  }
  return {
    _store: store,
    async insert(coll, doc) {
      const _id = doc._id || 'mem_' + (++seq) + '_' + Date.now().toString(36);
      // Deterministic _id = insert-if-absent claim (station claim, click
      // dedupe, ...). Duplicate must throw, never silently overwrite.
      if (store[coll].has(_id)) {
        const e = new Error('duplicate_id:' + _id); e.code = 'duplicate_id'; throw e;
      }
      store[coll].set(_id, Object.assign({}, doc, { _id }));
      return _id;
    },
    async update(coll, id, patch) {
      const cur = store[coll].get(id);
      if (!cur) return 0;
      store[coll].set(id, Object.assign({}, cur, patch));
      return 1;
    },
    // Conditional (CAS) update: patch only rows still matching `where`.
    // Synchronous body = atomic in the memory DB, mirroring a single
    // Mongo-style where().update() in CloudBase.
    async updateWhere(coll, where, patch) {
      let n = 0;
      for (const [id, doc] of [...store[coll].entries()]) {
        if (match(doc, where)) { store[coll].set(id, Object.assign({}, doc, patch)); n++; }
      }
      return n;
    },
    async removeWhere(coll, where) {
      let n = 0;
      for (const [id, doc] of [...store[coll].entries()]) {
        if (match(doc, where)) { store[coll].delete(id); n++; }
      }
      return n;
    },
    async getById(coll, id) { return store[coll].get(id) || null; },
    async remove(coll, id) { return store[coll].delete(id) ? 1 : 0; },
    async query(coll, opts) {
      const o = opts || {};
      let rows = [...store[coll].values()].filter((d) => match(d, o.where));
      const total = rows.length;
      if (o.orderBy) {
        const [field, dir] = o.orderBy;
        rows.sort((a, b) => {
          const c = (a[field] < b[field] ? -1 : a[field] > b[field] ? 1 : 0) * (dir === 'desc' ? -1 : 1);
          if (c) return c;
          return (String(a._id) < String(b._id) ? -1 : String(a._id) > String(b._id) ? 1 : 0) * (dir === 'desc' ? -1 : 1); // C33 _id tiebreak, same direction
        });
      }
      if (o.skip) rows = rows.slice(o.skip);
      if (o.limit) rows = rows.slice(0, Math.min(o.limit, 1000)); // C27 limit ceiling
      return { rows: rows.map((r) => Object.assign({}, r)), total };
    },
    async count(coll, where) {
      return [...store[coll].values()].filter((d) => match(d, where)).length;
    },
  };
}


// C34: compound conditions must MERGE, never overwrite — the old code did
// `if ('$in' in v) cond = _.in(v.$in)` which silently dropped any $gt/$lt
// already accumulated on the same field. Unknown $-operators throw
// (C40 defence in depth: a $where/$regex object can never reach the SDK).
function makeToWhere(_) {
  function toWhere(where) {
    const out = {};
    const ands = [];
    Object.entries(where || {}).forEach(([k, v]) => {
      if (k === '$or' && Array.isArray(v)) { ands.push(_.or(v.map((w) => toWhere(w)))); return; }
      if (k === '$and' && Array.isArray(v)) { v.forEach((w) => ands.push(toWhere(w))); return; }
      if (k.startsWith('$')) throw new Error('invalid_where_operator:' + k);
      if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) &&
          Object.keys(v).some((op) => op.startsWith('$'))) {
        let cond = null;
        const add = (c) => { cond = cond ? cond.and(c) : c; };
        for (const op of Object.keys(v)) {
          if (op === '$gt') add(_.gt(v.$gt));
          else if (op === '$gte') add(_.gte(v.$gte));
          else if (op === '$lt') add(_.lt(v.$lt));
          else if (op === '$lte') add(_.lte(v.$lte));
          else if (op === '$exists') add(_.exists(v.$exists));
          else if (op === '$in') add(_.in(v.$in));
          else if (op === '$ne') add(_.neq(v.$ne));
          else throw new Error('invalid_where_operator:' + op);
        }
        out[k] = cond;
      } else out[k] = v;
    });
    if (ands.length) return _.and([out].concat(ands));
    return out;
  }
  return toWhere;
}

let cached = null;
function getDb() {
  if (cached) return cached;
  if (process.env.COMMUNITY_DB === 'memory') { cached = makeMemoryDb(); return cached; }
  let tcb;
  try { tcb = require('@cloudbase/node-sdk'); }
  catch (e) { throw new Error('@cloudbase/node-sdk not installed; run npm install in the function dir'); }
  const app = tcb.init({ env: config.envId || tcb.SYMBOL_CURRENT_ENV });
  const db = app.database();
  const _ = db.command;
  const toWhere = makeToWhere(_);
  // Patch semantics must match the memory DB (Object.assign whole-field
  // replace). The SDK serializer flattens plain nested objects into
  // $set {"verifyReport.checks": ...}, which Mongo rejects when the
  // stored field is null ("Cannot create field 'checks' in element
  // {verifyReport: null}") — that crashed every live submission after
  // insert, leaving rows stuck in 'received'. Wrap object/array values
  // in _.set() so the whole field is replaced atomically.
  function toPatch(patch) {
    const out = {};
    Object.entries(patch || {}).forEach(([k, v]) => {
      out[k] = (v && typeof v === 'object' && !(v instanceof Date) &&
        !('operator' in v && 'operands' in v)) ? _.set(v) : v;
    });
    return out;
  }
  cached = {
    async insert(coll, doc) {
      // add() supports a caller-specified _id; a duplicate _id errors,
      // which is the insert-if-absent claim primitive handlers rely on.
      const r = await db.collection(coll).add(doc);
      const id = r.id || r._id;
      if (doc._id && id && id !== doc._id) {
        // SDK ignored our _id: claims would silently not be unique.
        // Fail closed instead of pretending the claim held.
        const e = new Error('specified_id_not_honoured'); e.code = 'specified_id_not_honoured'; throw e;
      }
      return id || doc._id;
    },
    async update(coll, id, patch) {
      const r = await db.collection(coll).doc(id).update(toPatch(patch));
      return r.updated || 0;
    },
    async updateWhere(coll, where, patch) {
      const r = await db.collection(coll).where(toWhere(where)).update(toPatch(patch));
      return r.updated || 0;
    },
    async removeWhere(coll, where) {
      const r = await db.collection(coll).where(toWhere(where)).remove();
      return r.deleted || 0;
    },
    async getById(coll, id) {
      const r = await db.collection(coll).doc(id).get();
      return (r.data && r.data[0]) || null;
    },
    async remove(coll, id) {
      const r = await db.collection(coll).doc(id).remove();
      return r.deleted || 0;
    },
    async query(coll, opts) {
      const o = opts || {};
      const where = toWhere(o.where);
      let q = db.collection(coll).where(where);
      if (o.orderBy) { q = q.orderBy(o.orderBy[0], o.orderBy[1] || 'asc'); q = q.orderBy('_id', o.orderBy[1] || 'asc'); } // C33 tiebreak
      if (o.skip) q = q.skip(o.skip);
      q = q.limit(Math.min(o.limit || 20, 1000)); // C27 limit ceiling
      if (o.skipCount) {
        const r = await q.get();
        const rows = r.data || [];
        return { rows, total: rows.length };
      }
      const [totalRes, r] = await Promise.all([
        db.collection(coll).where(where).count(),
        q.get(),
      ]);
      return { rows: r.data || [], total: totalRes.total || 0 };
    },
    async count(coll, where) {
      const r = await db.collection(coll).where(toWhere(where)).count();
      return r.total || 0;
    },
  };
  return cached;
}
function _resetForTest() { cached = null; }
module.exports = { getDb, makeMemoryDb, COLLECTIONS, _resetForTest, makeToWhere };
