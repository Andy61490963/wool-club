export class SiteError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function check(condition, status, message) {
  if (!condition) throw new SiteError(status, message);
}

export function field(value, label, max, optional = false) {
  if (optional && value == null) return '';
  check(typeof value === 'string', 400, '請填寫' + label);
  const result = value.trim();
  check(optional || result, 400, '請填寫' + label);
  check(result.length <= max, 400, label + '最多 ' + max + ' 字');
  check(!result.includes('\0'), 400, label + '包含無效字元');
  return result;
}

export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = fn();
    if (value instanceof Promise) throw new Error('交易內不可等待非同步工作');
    db.exec('COMMIT');
    return value;
  } catch (e) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw e;
  }
}
