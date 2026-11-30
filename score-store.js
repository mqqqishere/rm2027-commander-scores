(function (global) {
  'use strict';

  const endpoint = 'https://api.github.com/repos/mqqqishere/rm2027-commander-scores/issues';
  const cacheKey = 'rm2027-commander-scores:issues:v1';
  const ttl = 60 * 1000;
  const receiptKeys = ['version', 'matchId', 'score', 'result', 'redControl', 'blueControl',
    'seed', 'duration', 'answered', 'timedOut', 'direct', 'playedAt'];
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const loginPattern = /^[a-z0-9][a-z0-9_-]{0,38}$/i;
  const resultPoints = new Map([['win', 40], ['draw', 20], ['loss', 0]]);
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
    if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) ||
        Object.keys(receipt).length !== receiptKeys.length ||
        !receiptKeys.every(key => Object.hasOwn(receipt, key))) return false;
    const { version, matchId, duration, seed, direct, result, score, answered, timedOut, redControl, blueControl, playedAt } = receipt;
    if (version !== 1 || typeof matchId !== 'string' || !uuid.test(matchId) || !resultPoints.has(result) ||
        !utcDate(playedAt, true) || !integer(seed, 0, 0xffffffff) || !integer(duration, 1, 420) ||
        !integer(score, 0, 100) || !integer(direct, 0, 100000)) return false;
    // Routine calls are spaced at least 25 match seconds apart. Red can launch
    // at most four aircraft, each capable of producing an extra safety call.
    const maxCalls = Math.ceil(duration / 25) + 4;
    if (!integer(answered, 0, maxCalls) || !integer(timedOut, 0, maxCalls) || answered + timedOut > maxCalls) return false;
    // Both sides share four control points per second. The submitted totals
    // have been rounded independently, which can add one to their sum.
    const maxControl = 4 * duration;
    if (!integer(redControl, 0, maxControl) || !integer(blueControl, 0, maxControl) ||
        redControl + blueControl > maxControl + 1) return false;
    const controls = redControl + blueControl, calls = answered + timedOut;
    const expected = Math.round(resultPoints.get(result) + 40 * (controls ? redControl / controls : 0.5) +
      20 * (calls ? answered / calls : 0));
    return score === expected;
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
    if (!validReceipt(receipt) || issue.title !== '[Score] ' + receipt.matchId) return null;
    return { ...receipt, login: issue.user.login, submittedAt: issue.created_at, issue: issue.number };
  }

  function orderedUnique(records) {
    records.sort((a, b) => Date.parse(a.submittedAt) - Date.parse(b.submittedAt) || a.issue - b.issue);
    const seen = new Set();
    return records.filter(record => {
      const key = record.login.toLowerCase() + '/' + record.matchId;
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
