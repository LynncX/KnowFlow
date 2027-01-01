import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { randomUUID, createHash } from 'node:crypto'

export function check(ok, code = 'INVALID_INPUT') {
  if (!ok) throw Object.assign(new Error(code), { code })
}

export function required(value) {
  check(typeof value === 'string' && value.trim())
  return value
}

export function encode(value) {
  return JSON.stringify(value, (_, v) => {
    check(v === null || ['object','string','boolean'].includes(typeof v) || Number.isFinite(v))
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      check(Object.getPrototypeOf(v) === Object.prototype)
      return Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]]))
    }
    return v
  })
}

export function openStore(path, learner) {
  required(learner)
  const db = new DatabaseSync(path)
  const get = (sql, ...args) => db.prepare(sql).get(...args)
  const all = (sql, ...args) => db.prepare(sql).all(...args)
  const run = (sql, ...args) => db.prepare(sql).run(...args)

  function atomic(fn) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      check(!result?.then, 'ASYNC_TRANSACTION')
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000')
    atomic(() => {
      const { user_version: version } = get('PRAGMA user_version')
      if (!version) {
        check(!get('SELECT 1 FROM sqlite_schema LIMIT 1'), 'FOREIGN_DATABASE')
        db.exec(readFileSync(new URL('./001.sql', import.meta.url), 'utf8'))
        run('INSERT INTO library VALUES (?)', learner)
        db.exec('PRAGMA application_id=1262899761; PRAGMA user_version=1')
      } else {
        check(get('PRAGMA application_id').application_id === 1262899761, 'FOREIGN_DATABASE')
        check(version === 1, 'UNSUPPORTED_SCHEMA')
        check(get('SELECT learner FROM library').learner === learner, 'WRONG_LEARNER')
      }
      for (const name of ['content','perception','knowledge']) {
        const sql = readFileSync(new URL('../' + name + '/schema.sql',import.meta.url),'utf8')
        const digest = createHash('sha256').update(sql.replaceAll('\r\n','\n')).digest('hex')
        const installed = get('SELECT digest FROM extensions WHERE name=?',name)
        if (installed) check(installed.digest === digest,'EXTENSION_MIGRATION_REQUIRED')
        else if (sql.trim()) {
          db.exec(sql)
          run('INSERT INTO extensions VALUES (?,?)',name,digest)
        }
      }
    })
  } catch (error) {
    db.close()
    throw error
  }

  function create(kind) {
    const id = 'kf://' + kind + '/' + randomUUID()
    run('INSERT INTO objects VALUES (?,?,?)', id, kind, Date.now())
    return id
  }

  function command(name, meta, input, fn) {
    for (const field of ['key','actor','device','session']) required(meta[field])
    check(Number.isSafeInteger(meta.occurred) && meta.occurred >= 0)
    const digest = createHash('sha256').update(encode({name,meta,input})).digest('hex')
    return atomic(() => {
      const prior = get('SELECT * FROM receipts WHERE key=?', meta.key)
      if (prior) {
        check(prior.digest === digest, 'KEY_REUSED')
        return JSON.parse(prior.result)
      }
      const result = encode(fn())
      run('INSERT INTO receipts VALUES (?,?,?)',meta.key,digest,result)
      return JSON.parse(result)
    })
  }
  return {get,all,run,create,command,atomic,close: () => db.close()}
}
