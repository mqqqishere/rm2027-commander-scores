(function (global) {
  'use strict';

  const endpoint = 'https://api.github.com/repos/mqqqishere/rm2027-commander-scores/issues';
  const cacheKey = 'rm2027-commander-scores:seasons:v2';
  const ttl = 60 * 1000;
  const loginPattern = /^[a-z0-9][a-z0-9_-]{0,38}$/i;
  let lastSnapshot = null;
  let pending = null;

  function integer(value, min, max) {
    return Number.isSafeInteger(value) && value >= min && value <= max;
  }

  function utcDate(value, millisecondsRequired = false) {
    if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return false;
    const n = Date.parse(value);
    if (!Number.isFinite(n)) return false;
    const canonical = new Date(n).toISOString();
    return canonical === value || (!millisecondsRequired && canonical.replace('.000Z', 'Z') === value);
  }

  function validReceipt(receipt) {
    if (!receipt || Object.keys(receipt).sort().join(',') !== 'name,rank,winRate') return false;
    const {name,rank,winRate}=receipt;
    return typeof name==='string' && name===name.trim() && name.length>0 && name.length<=32 &&
      !/[\u0000-\u001f\u007f]/u.test(name) &&
      (integer(rank,1,32) || ['5–8','9–16','17–32'].includes(rank)) &&
      Number.isFinite(winRate) && winRate>=0 && winRate<=100 && Number(winRate.toFixed(2))===winRate;
  }

  function parseIssue(issue) {
    if (!issue || issue.pull_request || issue.state_reason === 'not_planned' || issue.user?.type !== 'User' ||
        typeof issue.user.login !== 'string' || !loginPattern.test(issue.user.login) ||
        !integer(issue.number, 1, Number.MAX_SAFE_INTEGER) || !utcDate(issue.created_at) ||
        !Array.isArray(issue.labels) || issue.labels.some(label => {
          const name = typeof label === 'string' ? label : label?.name;
          return typeof name === 'string' && name.toLowerCase() === 'score-hidden';
        })) return null;
    if (typeof issue.title !== 'string' || typeof issue.body !== 'string' || issue.body.length > 8192) return null;
    const body = /^```json\r?\n([\s\S]+?)\r?\n```(?:\r?\n)?$/.exec(issue.body);
    if (!body || body[0] !== issue.body) return null;
    let receipt;
    try { receipt = JSON.parse(body[1]); } catch { return null; }
    if (!validReceipt(receipt) || issue.title !== '[赛季成绩]') return null;
    return { ...receipt, login: issue.user.login, submittedAt: issue.created_at, issue: issue.number };
  }

  function orderedUnique(records) {
    records.sort((a, b) => Date.parse(a.submittedAt) - Date.parse(b.submittedAt) || a.issue - b.issue);
    const seen = new Set();
    return records.filter(record => {
      const key = record.issue;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function storedSnapshot() {
    try {
      const raw = global.localStorage.getItem(cacheKey);
      if (!raw) return null;
      const data = JSON.parse(raw);
      if (data?.version !== 1 || !utcDate(data.updatedAt, true) || !Array.isArray(data.records)) return null;
      if (lastSnapshot?.updatedAt === data.updatedAt) return lastSnapshot;
      const rows = [];
      for (const record of data.records) {
        if (!record || typeof record !== 'object') return null;
        const { login, submittedAt, issue, ...receipt } = record;
        if (typeof login !== 'string' || !loginPattern.test(login) || !utcDate(submittedAt) ||
            !integer(issue, 1, Number.MAX_SAFE_INTEGER) || !validReceipt(receipt)) return null;
        rows.push({ ...receipt, login, submittedAt, issue });
      }
      return { version: 1, updatedAt: data.updatedAt, records: orderedUnique(rows) };
    } catch { return null; }
  }

  async function readPages() {
    const records = [];
    for (let page = 1; ; page++) {
      const url = new URL(endpoint);
      url.search = 'state=all&sort=created&direction=asc&per_page=100';
      if (page > 1) url.searchParams.set('page', page);
      const response = await global.fetch(url.href, {
        method: 'GET', credentials: 'omit', cache: 'no-store', redirect: 'error',
        headers: { Accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(20000)
      });
      if (!response.ok) throw new Error('GitHub 成绩读取失败 (HTTP ' + response.status + ')');
      const issues = await response.json();
      if (!Array.isArray(issues)) throw new Error('GitHub 成绩列表格式异常');
      for (const issue of issues) {
        const record = parseIssue(issue);
        if (record) records.push(record);
      }
      // Never fetch a server-provided URL. Use only the next page number at the
      // fixed endpoint. A full page without an exposed Link gets one more read.
      const link = response.headers.get('Link');
      const more = link ? /;\s*rel="next"/i.test(link) : issues.length === 100;
      if (!more || !issues.length) break;
    }
    return { version: 1, updatedAt: new Date().toISOString(), records: orderedUnique(records) };
  }

  async function update(previous) {
    let data;
    try {
      data = await readPages();
    } catch (error) {
      if (!previous) throw error;
      return { ...previous, cached: true };
    }
    lastSnapshot = data;
    try { global.localStorage.setItem(cacheKey, JSON.stringify(data)); } catch { /* The session snapshot remains usable. */ }
    return { ...data, cached: false };
  }

  function load({ refresh = false } = {}) {
    if (pending) return pending;
    const stored = storedSnapshot();
    if (stored && (!lastSnapshot || stored.updatedAt > lastSnapshot.updatedAt)) lastSnapshot = stored;
    const age = Date.now() - Date.parse(lastSnapshot?.updatedAt);
    if (!refresh && age >= 0 && age < ttl) return Promise.resolve({ ...lastSnapshot, cached: true });
    pending = update(lastSnapshot).finally(() => { pending = null; });
    return pending;
  }

  global.ScoreStore = Object.freeze({ load });
})(window);
