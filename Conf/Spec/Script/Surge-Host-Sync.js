/**
 * Sub-Store 节点 [Host] 替换脚本
 * 功能：优先从 context.raw 读取 Surge 原文解析 [Host] 段并替换剩余节点的 p.server（无有效 Surge context.raw 时按需回退 URL 拉取）；拉取失败或节点为空时按 TTL 回退本地缓存
 * 参数（$arguments）：preferV4=1&preferV6=0&ttl=259200&fallbackProxies=1&fixWsHost=1&httpFallback=1&failCooldown=600&timeout=8000&ua=Surge%20iOS/4063&maxHops=5
 * 作者：https://github.com/Rabbit-Spec
 * 日期：2027-01-01
 * 版本：0.0.6
 */

const TLS_PROTOCOLS = new Set([
  "trojan",
  "anytls",
  "hysteria",
  "hysteria2",
  "tuic",
  "juicity",
  "https",
  "http2",
  "socks5-tls",
  "masque",
  "trust-tunnel",
]);
const IGNORED_HOST_KEYS = new Set(["localhost", "*.local"]);
const IGNORED_HOST_VALUES = new Set(["0.0.0.0", "::", "127.0.0.1", "::1", "localhost"]);
const DEFAULT_UA = "Surge iOS/4063";

async function operator(proxies = [], targetPlatform, context) {
  const $ = $substore;
  const options = parseOptions();
  const inputProxies = Array.isArray(proxies) ? proxies : [];
  const sources = [];

  for (const [key, value] of Object.entries(context?.source || {})) {
    if (!key.startsWith("_") && value && typeof value === "object" && (value.url || value.content || value.source)) {
      sources.push({ key, meta: value });
    }
  }

  if (sources.length === 0) {
    return inputProxies;
  }

  const isSingle = sources.length === 1;
  const sourceKeys = new Set(sources.map((s) => s.key));

  // 统计各子订阅节点数量，统一按单订阅粒度处理替换与缓存
  const countBySub = new Map(sources.map((s) => [s.key, 0]));
  for (const p of inputProxies) {
    if (isSingle) {
      countBySub.set(sources[0].key, (countBySub.get(sources[0].key) || 0) + 1);
    } else if (p?.subName && sourceKeys.has(p.subName)) {
      countBySub.set(p.subName, (countBySub.get(p.subName) || 0) + 1);
    }
  }

  const activeSources = sources.filter((s) => (countBySub.get(s.key) || 0) > 0);
  const emptySources = sources.filter((s) => (countBySub.get(s.key) || 0) === 0);

  const hostMapBySub = new Map();
  const validSubs = new Set();

  await Promise.all(
    activeSources.map(async ({ key, meta }) => {
      const hostMap = await resolveHostMap($, key, meta, context, isSingle, options);
      if (hostMap) {
        if (hostMap.valid) {
          validSubs.add(key);
        }
        if (hasRules(hostMap)) {
          hostMapBySub.set(key, hostMap);
        }
      }
    })
  );

  // 保持原节点顺序执行浅拷贝替换，并按单订阅收集结果用于独立缓存
  const groupedResult = new Map(activeSources.map((s) => [s.key, []]));
  const replacedBySub = new Map();
  const result = inputProxies.map((p) => {
    const subKey = isSingle ? sources[0].key : (p?.subName && sourceKeys.has(p.subName) ? p.subName : null);
    if (!subKey) return p;

    const hostMap = hostMapBySub.get(subKey);
    let out = p;
    if (hostMap) {
      const mapped = applyHostMapping(p, hostMap, options);
      if (mapped.changed) {
        replacedBySub.set(subKey, (replacedBySub.get(subKey) || 0) + 1);
        out = mapped.proxy;
      }
    }

    const bucket = groupedResult.get(subKey);
    if (bucket) bucket.push(out);
    return out;
  });

  // 按单订阅更新有效节点缓存（无 [Host] 但配置有效时也正常刷新，防止缓存陈旧）
  for (const { key } of activeSources) {
    const subProxies = groupedResult.get(key) || [];
    const replaced = replacedBySub.get(key) || 0;
    const hostMap = hostMapBySub.get(key);

    if (subProxies.length > 0 && validSubs.has(key)) {
      writeCache(`substore_host_sync_proxies_${key}`, { proxies: subProxies }, $, options.ttl);
    }

    if (hostMap) {
      console.log(`[HostSync][${key}] 共 ${subProxies.length} 个节点，替换 ${replaced} 个 (来源: ${hostMap.origin})`);
    }
  }

  // 对本次为空的子订阅独立尝试缓存回退，避免组合订阅中单个源故障导致节点静默丢失
  for (const { key } of emptySources) {
    if (!options.fallbackProxies) {
      console.log(`[HostSync][${key}] 当前节点为空，已禁用节点缓存回退`);
      continue;
    }

    const cached = readCache(`substore_host_sync_proxies_${key}`, $, options.ttl);
    if (Array.isArray(cached?.proxies) && cached.proxies.length > 0) {
      const ts = formatTimestamp(cached.updatedAt);
      console.log(`[HostSync][${key}] 当前节点为空，回退上次缓存节点(${cached.proxies.length} 个, ${ts})`);
      result.push(...cached.proxies);
    } else {
      console.log(`[HostSync][${key}] 当前节点为空，无可用节点缓存`);
    }
  }

  return result;
}

function parseOptions() {
  const args = typeof $arguments !== "undefined" && $arguments && typeof $arguments === "object" ? $arguments : {};
  const preferV4 = parseBool(args.preferV4, true);
  const preferV6 = parseBool(args.preferV6, false);

  let ipPref = "v4";
  if (preferV6) {
    ipPref = "v6";
  } else if (!preferV4) {
    ipPref = "first";
  }

  return {
    ipPref,
    ttl: parseNonNegInt(args.ttl, 259200),
    fallbackProxies: parseBool(args.fallbackProxies, true),
    fixWsHost: parseBool(args.fixWsHost, true),
    httpFallback: parseBool(args.httpFallback, true),
    failCooldown: parseNonNegInt(args.failCooldown, 600),
    timeout: parsePositiveInt(args.timeout, 8000),
    ua: typeof args.ua === "string" && args.ua.trim() ? args.ua.trim() : "",
    maxHops: parsePositiveInt(args.maxHops, 5),
  };
}

function parseBool(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "boolean") return value;
  const s = String(value).trim().toLowerCase();
  if (s === "1" || s === "true" || s === "yes" || s === "on") return true;
  if (s === "0" || s === "false" || s === "no" || s === "off") return false;
  return fallback;
}

function parseNonNegInt(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

function parsePositiveInt(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

async function resolveHostMap($, subKey, subMeta, context, isSingle, options) {
  const cacheKey = `substore_host_sync_${subKey}`;
  const coolKey = `substore_host_sync_cool_${subKey}`;

  // Step A: 优先直接读取 Sub-Store 已获取的 context.raw / 本地订阅内容，避免二次请求
  const rawContent = extractRawContent(context, subKey, subMeta, isSingle);
  if (rawContent) {
    const body = String(rawContent).replace(/^\uFEFF/, "");
    if (!isHtmlError(body) && isSurgeConfig(body)) {
      return handleSurgeBody($, subKey, cacheKey, coolKey, body, "context.raw", options);
    }

    if (isHtmlError(body)) {
      return fallbackFromCache($, subKey, cacheKey, "context.raw 返回 HTML 错误页", options.ttl);
    }

    if (!subMeta?.url || !options.httpFallback) {
      return fallbackFromCache($, subKey, cacheKey, "context.raw 非有效 Surge 配置", options.ttl);
    }
  }

  // Step B: 无有效 Surge context.raw 时，按配置回退 URL 拉取
  if (options.httpFallback && subMeta?.url) {
    const cool = readCache(coolKey, $, 0);
    if (cool && Number(cool.until) > Date.now()) {
      const reason = `冷却中(${cool.reason || "上次拉取非有效 Surge 源"})`;
      return fallbackFromCache($, subKey, cacheKey, reason, options.ttl);
    }

    try {
      const req = {
        url: subMeta.url,
        headers: {
          "User-Agent": options.ua || subMeta.ua || DEFAULT_UA,
        },
        timeout: options.timeout,
      };
      applyProxyOption(req, subMeta.proxy);

      const res = await $.http.get(req);
      const status = res?.status ?? res?.statusCode;
      if (status !== undefined && (status < 200 || status >= 300)) {
        throw new Error(`HTTP ${status}`);
      }

      const rawBody = typeof res === "string" ? res : (res?.body || "");
      const body = String(rawBody).replace(/^\uFEFF/, "");

      if (!body || isHtmlError(body)) {
        throw new Error("响应为空或返回 HTML 错误页");
      }
      if (!isSurgeConfig(body)) {
        setCooldown(coolKey, "非 Surge 配置格式", options.failCooldown, $);
        throw new Error("响应不含有效 Surge 配置段");
      }

      return handleSurgeBody($, subKey, cacheKey, coolKey, body, "http", options);
    } catch (err) {
      const msg = err?.message || String(err);
      if (options.failCooldown > 0) {
        setCooldown(coolKey, msg, options.failCooldown, $);
      }
      const cachedMap = fallbackFromCache($, subKey, cacheKey, `拉取失败(${msg})`, options.ttl);
      if (cachedMap) return cachedMap;

      console.log(`[HostSync][${subKey}] 拉取失败(${msg})，无可用缓存`);
      return null;
    }
  }

  // Step C: 无 context.raw 且未走远程拉取
  return fallbackFromCache($, subKey, cacheKey, "无可用订阅原文", options.ttl);
}

function handleSurgeBody($, subKey, cacheKey, coolKey, body, origin, options) {
  const parsed = parseSurgeHostSection(body, options.ipPref);
  if (hasRules(parsed)) {
    removeCache(coolKey, $);
    writeCache(cacheKey, parsed, $, options.ttl);
    return { ...parsed, origin, valid: true };
  }

  // 完整有效配置（含 [Proxy]）但无 [Host]：视为机场已取消映射，主动清理旧缓存避免死锁旧 IP
  if (hasProxySection(body)) {
    removeCache(coolKey, $);
    removeCache(cacheKey, $);
    return { rules: [], origin, valid: true };
  }

  return fallbackFromCache($, subKey, cacheKey, `${origin} 不含 [Proxy] 段且无有效 [Host]`, options.ttl);
}

function applyProxyOption(req, proxy) {
  if (!proxy) return;
  if (/^(https?|socks5h?):\/\//i.test(proxy)) {
    req.proxy = proxy;
    return;
  }
  if (typeof $loon !== "undefined") {
    req.node = proxy;
    return;
  }
  if (typeof $task !== "undefined") {
    req.opts = { ...(req.opts || {}), policy: proxy };
    return;
  }
  if (typeof process !== "undefined" && process?.versions?.node && typeof $httpClient === "undefined") {
    req.proxy = proxy;
    return;
  }
  req.policy = proxy;
}

function setCooldown(coolKey, reason, failCooldown, $) {
  if (!failCooldown || failCooldown <= 0) return;
  writeCache(coolKey, { until: Date.now() + failCooldown * 1000, reason }, $, 0, true);
}

function extractRawContent(context, subKey, subMeta, isSingle) {
  const raw = context?.raw;
  if (typeof raw === "string") {
    return isSingle ? raw : "";
  }
  if (Array.isArray(raw)) {
    return isSingle ? readRawEntry(raw) : "";
  }
  if (raw && typeof raw === "object") {
    const hit = readRawEntry(raw[subKey]);
    if (hit) return hit;
  }
  return readRawEntry(subMeta?.content);
}

function readRawEntry(entry) {
  if (!entry) return "";
  if (typeof entry === "string") return entry;
  if (Array.isArray(entry)) {
    return entry.map(readRawEntry).filter(Boolean).join("\n");
  }
  if (typeof entry === "object") {
    for (const field of ["raw", "content", "body", "text"]) {
      if (typeof entry[field] === "string" && entry[field]) {
        return entry[field];
      }
    }
  }
  return "";
}

function isHtmlError(body) {
  return /^\s*(<!doctype|<html\b)/i.test(body);
}

function isSurgeConfig(body) {
  return /^\s*\[(General|Proxy|Host|Rule)\]\s*$/im.test(body);
}

function hasProxySection(body) {
  return /^\s*\[Proxy\]\s*$/im.test(body);
}

function fallbackFromCache($, subKey, cacheKey, reason, ttlSec) {
  const cached = readCache(cacheKey, $, ttlSec);
  const normalized = normalizeHostMap(cached);
  if (hasRules(normalized)) {
    const ts = formatTimestamp(cached?.updatedAt);
    console.log(`[HostSync][${subKey}] ${reason}，回退缓存(${ts})`);
    return {
      ...normalized,
      origin: "cache",
      valid: false,
    };
  }
  return null;
}

function normalizeHostMap(cached) {
  if (!cached || typeof cached !== "object") return { rules: [] };
  if (Array.isArray(cached.rules)) {
    return { rules: cached.rules };
  }

  // 兼容读取 0.0.5 旧版缓存结构（exactMap + wildcardRules）
  const rules = [];
  if (cached.exactMap && typeof cached.exactMap === "object") {
    for (const [pattern, target] of Object.entries(cached.exactMap)) {
      if (pattern && target) {
        rules.push({ pattern: pattern.toLowerCase(), isWildcard: false, target: String(target) });
      }
    }
  }
  if (Array.isArray(cached.wildcardRules)) {
    for (const rule of cached.wildcardRules) {
      if (rule?.suffix && rule?.target) {
        rules.push({
          pattern: `*${String(rule.suffix).toLowerCase()}`,
          isWildcard: true,
          target: String(rule.target),
        });
      }
    }
  }
  return { rules };
}

function readRawStore(key, $) {
  let raw = null;
  if (typeof $persistentStore !== "undefined" && typeof $persistentStore.read === "function") {
    raw = $persistentStore.read(key);
  }
  if (!raw && $ && typeof $.read === "function") {
    raw = $.read(`#${key}`) ?? $.read(key);
  }
  return raw;
}

function readCache(key, $, ttlSec = 0) {
  try {
    const raw = readRawStore(key, $);
    if (!raw) return null;
    const data = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!data || typeof data !== "object") return null;

    if (ttlSec > 0 && data.updatedAt) {
      if (Date.now() - Number(data.updatedAt) > ttlSec * 1000) {
        return null;
      }
    }
    return data;
  } catch (err) {
    console.log(`[HostSync] 读取缓存失败(${key}): ${err?.message || err}`);
    return null;
  }
}

function writeCache(key, payload, $, ttlSec = 0, force = false) {
  try {
    const now = Date.now();
    const sig = hashString(JSON.stringify(payload));

    if (!force) {
      const existingRaw = readRawStore(key, $);
      if (existingRaw) {
        try {
          const existing = typeof existingRaw === "string" ? JSON.parse(existingRaw) : existingRaw;
          const age = now - Number(existing?.updatedAt || 0);
          const halfTtl = ttlSec > 0 ? (ttlSec * 1000) / 2 : Infinity;
          if (existing?.sig === sig && age >= 0 && age < halfTtl) {
            return true;
          }
        } catch (_) {
          // 旧缓存损坏时直接覆写
        }
      }
    }

    const str = JSON.stringify({ updatedAt: now, sig, ...payload });
    if (typeof $persistentStore !== "undefined" && typeof $persistentStore.write === "function") {
      if ($persistentStore.write(str, key)) return true;
    }
    if ($ && typeof $.write === "function") {
      return Boolean($.write(str, `#${key}`));
    }
  } catch (err) {
    console.log(`[HostSync] 写入缓存失败(${key}): ${err?.message || err}`);
  }
  return false;
}

function removeCache(key, $) {
  try {
    if (typeof $persistentStore !== "undefined") {
      if (typeof $persistentStore.remove === "function") {
        $persistentStore.remove(key);
      } else if (typeof $persistentStore.write === "function") {
        $persistentStore.write("", key);
      }
    }
    if ($ && typeof $.write === "function") {
      $.write("", `#${key}`);
    }
  } catch (err) {
    console.log(`[HostSync] 清理缓存失败(${key}): ${err?.message || err}`);
  }
}

function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function formatTimestamp(ts) {
  return ts ? new Date(Number(ts)).toISOString() : "unknown";
}

function hasRules(hostMap) {
  return Boolean(hostMap && Array.isArray(hostMap.rules) && hostMap.rules.length > 0);
}

function applyHostMapping(p, hostMap, options) {
  if (!p || !p.server) return { changed: false, proxy: p };

  const oldServer = String(p.server).trim();
  const newServer = resolveHost(oldServer, hostMap.rules, options.maxHops);

  if (!newServer || newServer.toLowerCase() === oldServer.toLowerCase()) {
    return { changed: false, proxy: p };
  }

  let next = { ...p, server: newServer };
  const oldIsIP = isIP(oldServer);

  if (!oldIsIP) {
    if (!next.sni && !next.servername && isTlsProxy(next)) {
      next.sni = oldServer;
    }
    if (options.fixWsHost) {
      next = backfillTransportHost(next, oldServer);
    }
  }

  return { changed: true, proxy: next };
}

function backfillTransportHost(proxy, host) {
  const network = String(proxy.network || "").toLowerCase();
  const type = String(proxy.type || "").toLowerCase();
  let next = proxy;

  if (network === "ws" || network === "httpupgrade" || (next["ws-opts"] && typeof next["ws-opts"] === "object")) {
    const wsOpts = next["ws-opts"] && typeof next["ws-opts"] === "object" ? next["ws-opts"] : {};
    const headers = wsOpts.headers && typeof wsOpts.headers === "object" ? wsOpts.headers : {};
    if (!hasHeaderKey(headers, "host")) {
      next = { ...next, "ws-opts": { ...wsOpts, headers: { ...headers, Host: host } } };
    }
  }

  if (network === "h2" || (next["h2-opts"] && typeof next["h2-opts"] === "object")) {
    const h2Opts = next["h2-opts"] && typeof next["h2-opts"] === "object" ? next["h2-opts"] : {};
    const hasHost = Array.isArray(h2Opts.host) ? h2Opts.host.some(Boolean) : Boolean(h2Opts.host);
    if (!hasHost) {
      next = { ...next, "h2-opts": { ...h2Opts, host: [host] } };
    }
  }

  if (network === "http" || (next["http-opts"] && typeof next["http-opts"] === "object")) {
    const httpOpts = next["http-opts"] && typeof next["http-opts"] === "object" ? next["http-opts"] : {};
    const headers = httpOpts.headers && typeof httpOpts.headers === "object" ? httpOpts.headers : {};
    if (!hasHeaderKey(headers, "host")) {
      next = { ...next, "http-opts": { ...httpOpts, headers: { ...headers, Host: [host] } } };
    }
  }

  if (type === "ss") {
    const plugin = String(next.plugin || "").toLowerCase();
    const pluginOpts = next["plugin-opts"] && typeof next["plugin-opts"] === "object" ? next["plugin-opts"] : null;
    const isObfs = plugin === "obfs" || (pluginOpts && /^(http|tls)$/i.test(String(pluginOpts.mode || "")));
    if (isObfs && (!pluginOpts || !pluginOpts.host)) {
      next = { ...next, "plugin-opts": { ...(pluginOpts || {}), host } };
    }
  }

  return next;
}

function hasHeaderKey(headers, targetLower) {
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === targetLower) {
      if (Array.isArray(v)) return v.some(Boolean);
      return Boolean(v);
    }
  }
  return false;
}

function parseSurgeHostSection(content, ipPref = "v4") {
  const rules = [];
  const seenPatterns = new Set();
  const lines = String(content).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");

  let inHost = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";") || line.startsWith("//")) {
      continue;
    }

    const section = line.match(/^\[([^\]]+)\]$/);
    if (section) {
      inHost = section[1].trim().toLowerCase() === "host";
      continue;
    }

    if (!inHost) continue;

    const clean = stripInlineComment(line).trim();
    const eqIdx = clean.indexOf("=");
    if (eqIdx <= 0) continue;

    const key = clean.slice(0, eqIdx).trim().toLowerCase();
    if (
      !key ||
      IGNORED_HOST_KEYS.has(key) ||
      /^(domain-set:|rule-set:)/i.test(key) ||
      seenPatterns.has(key)
    ) {
      continue;
    }

    const rhs = clean.slice(eqIdx + 1).trim();
    const target = selectHostTarget(rhs, ipPref);
    if (!target) continue;

    seenPatterns.add(key);
    rules.push({
      pattern: key,
      isWildcard: key.includes("*") || key.includes("?"),
      target,
    });
  }

  return { rules };
}

function stripInlineComment(line) {
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === "\\") {
        i++;
      } else if (ch === quote) {
        quote = "";
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }

    const prevIsSpace = i === 0 || /\s/.test(line[i - 1]);
    if (prevIsSpace && (ch === "#" || ch === ";" || (ch === "/" && line[i + 1] === "/"))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function selectHostTarget(rhs, ipPref) {
  const parts = splitCsvRespectQuotes(rhs);
  const candidates = [];
  let hasDnsDirective = false;

  for (const part of parts) {
    const item = part.trim().replace(/^["']|["']$/g, "").trim();
    if (!item) continue;

    if (/^(server:|script:|system$|syslib$|force-syslib$)/i.test(item)) {
      hasDnsDirective = true;
      continue;
    }

    const unbracketed = stripBrackets(item);
    if (IGNORED_HOST_VALUES.has(unbracketed.toLowerCase())) {
      continue;
    }

    candidates.push(isIPv6(unbracketed) ? unbracketed : item);
  }

  if (candidates.length === 0) return "";

  const v4List = candidates.filter(isIPv4);
  const v6List = candidates.filter(isIPv6);

  if (ipPref === "v4" && v4List.length > 0) return v4List[0];
  if (ipPref === "v6" && v6List.length > 0) return v6List[0];

  // 带 server:/script:/system 的 Alias（如 foo.com = bar.com, server:8.8.8.8）若仅剩域名，跳过以免丢失 DNS 绑定语义
  if (hasDnsDirective && v4List.length === 0 && v6List.length === 0) {
    return "";
  }

  return candidates[0];
}

function splitCsvRespectQuotes(str) {
  const out = [];
  let cur = "";
  let quote = "";

  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (quote) {
      if (ch === "\\" && i + 1 < str.length) {
        cur += ch + str[++i];
      } else {
        if (ch === quote) quote = "";
        cur += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function compileGlob(pattern) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`, "i");
}

/**
 * Surge 原生对 Alias 不做二次匹配；此处保留最多 maxHops 跳以兼容部分机场的多层域名别名映射
 */
function resolveHost(host, rules, maxHops = 5) {
  if (!Array.isArray(rules) || rules.length === 0) return String(host).trim();

  let current = String(host).trim();
  const visited = new Set([current.toLowerCase()]);
  const regexCache = new Map();

  for (let hop = 0; hop < maxHops; hop++) {
    const lower = current.toLowerCase();
    let next = "";

    for (const rule of rules) {
      if (!rule?.pattern || !rule?.target) continue;
      if (!rule.isWildcard) {
        if (lower === rule.pattern) {
          next = rule.target;
          break;
        }
      } else {
        let re = regexCache.get(rule.pattern);
        if (!re) {
          re = compileGlob(rule.pattern);
          regexCache.set(rule.pattern, re);
        }
        if (re.test(current)) {
          next = rule.target;
          break;
        }
      }
    }

    if (!next) break;
    const nextLower = next.toLowerCase();
    if (visited.has(nextLower)) break;

    visited.add(nextLower);
    current = next;
  }

  return current;
}

function isTlsProxy(p) {
  return (
    Boolean(p.tls) ||
    TLS_PROTOCOLS.has(String(p.type || "").toLowerCase()) ||
    Boolean(p["reality-opts"]) ||
    Boolean(p["reality-public-key"])
  );
}

function stripBrackets(str) {
  return str.startsWith("[") && str.endsWith("]") ? str.slice(1, -1) : str;
}

function isIPv4(str) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(str);
  if (!m) return false;
  for (let i = 1; i <= 4; i++) {
    const n = Number(m[i]);
    if (n < 0 || n > 255) return false;
  }
  return true;
}

function isIPv6(str) {
  const s = stripBrackets(str);
  if (!s.includes(":") || /[^0-9a-fA-F:.]/.test(s)) return false;
  const halves = s.split("::");
  if (halves.length > 2) return false;

  const parseGroups = (part) => (part ? part.split(":") : []);
  const left = parseGroups(halves[0]);
  const right = halves.length === 2 ? parseGroups(halves[1]) : [];
  const groups = [...left, ...right];

  let count = 0;
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    if (g.includes(".")) {
      if (i !== groups.length - 1 || !isIPv4(g)) return false;
      count += 2;
    } else if (/^[0-9a-fA-F]{1,4}$/.test(g)) {
      count += 1;
    } else {
      return false;
    }
  }

  return halves.length === 2 ? count < 8 : count === 8;
}

function isIP(str) {
  return isIPv4(str) || isIPv6(str);
}
