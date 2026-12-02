/**
 * Sub-Store 节点 [Host] 替换脚本
 * 功能：每次更新订阅时自动拉取 Surge 原文，解析 [Host] 段并替换剩余节点的 p.server
 * 作者：https://github.com/Rabbit-Spec
 * 版本：0.0.2
 */

const TLS_PROTOCOLS = new Set(["trojan", "anytls", "hysteria", "hysteria2", "tuic", "juicity"]);
const IGNORED_HOST_KEYS = new Set(["localhost", "*.local"]);
const IGNORED_HOST_VALUES = new Set(["0.0.0.0", "::", "127.0.0.1", "::1", "localhost"]);

async function operator(proxies = [], targetPlatform, context) {
  if (!Array.isArray(proxies) || proxies.length === 0) {
    return proxies;
  }

  const $ = $substore;
  const sources = [];
  for (const [key, value] of Object.entries(context?.source || {})) {
    if (!key.startsWith("_") && value && value.url) {
      sources.push({ key, meta: value });
    }
  }

  if (sources.length === 0) {
    return proxies;
  }

  // 单订阅模式：直接作用于剩余全部节点
  if (sources.length === 1) {
    const { key, meta } = sources[0];
    const hostMap = await fetchHostMap($, key, meta);
    if (!hasRules(hostMap)) {
      return proxies;
    }

    let replaced = 0;
    const result = proxies.map((p) => {
      if (applyHostMapping(p, hostMap)) replaced++;
      return p;
    });

    console.log(`[HostSync][${key}] 共 ${proxies.length} 个节点，替换 ${replaced} 个`);
    return result;
  }

  // 组合订阅模式：仅拉取筛选后仍有节点的子订阅，按 p.subName 隔离替换
  const activeSubs = new Set(proxies.map((p) => p?.subName).filter(Boolean));
  const activeSources = sources.filter((s) => activeSubs.has(s.key));
  if (activeSources.length === 0) {
    return proxies;
  }

  const mapBySub = new Map();
  await Promise.all(
    activeSources.map(async ({ key, meta }) => {
      const hostMap = await fetchHostMap($, key, meta);
      if (hasRules(hostMap)) {
        mapBySub.set(key, hostMap);
      }
    })
  );

  if (mapBySub.size === 0) {
    return proxies;
  }

  let replaced = 0;
  const result = proxies.map((p) => {
    const hostMap = mapBySub.get(p?.subName);
    if (hostMap && applyHostMapping(p, hostMap)) replaced++;
    return p;
  });

  console.log(`[HostSync][Collection] 共 ${proxies.length} 个节点，替换 ${replaced} 个`);
  return result;
}

async function fetchHostMap($, subKey, subMeta) {
  const cacheKey = `substore_host_sync_${subKey}`;

  try {
    const req = {
      url: subMeta.url,
      headers: {
        "User-Agent": subMeta.ua || "Surge/3350",
      },
      timeout: 8000,
    };
    if (subMeta.proxy) {
      req.policy = subMeta.proxy;
    }

    const res = await $.http.get(req);
    const status = res?.status ?? res?.statusCode;
    if (status !== undefined && (status < 200 || status >= 300)) {
      throw new Error(`HTTP ${status}`);
    }

    const rawBody = typeof res === "string" ? res : (res?.body || "");
    const body = String(rawBody).replace(/^\uFEFF/, "");

    if (!body || /^\s*(<!doctype|<html\b)/i.test(body)) {
      throw new Error("响应为空或返回 HTML 错误页");
    }
    if (!/^\s*\[(General|Proxy|Host|Rule)\]\s*$/im.test(body)) {
      throw new Error("响应不含有效 Surge 配置段");
    }

    const parsed = parseSurgeHostSection(body);
    if (hasRules(parsed)) {
      try {
        $.write(JSON.stringify({ updatedAt: Date.now(), ...parsed }), cacheKey);
      } catch (_) {}
    }
    return parsed;
  } catch (err) {
    try {
      const cached = $.read(cacheKey);
      if (cached) {
        const data = JSON.parse(cached);
        const ts = data.updatedAt ? new Date(data.updatedAt).toISOString() : "unknown";
        console.log(`[HostSync][${subKey}] 拉取失败(${err?.message || err})，回退缓存(${ts})`);
        return {
          exactMap: data.exactMap || {},
          wildcardRules: data.wildcardRules || [],
        };
      }
    } catch (_) {}

    console.log(`[HostSync][${subKey}] 拉取失败(${err?.message || err})，无可用缓存`);
    return null;
  }
}

function hasRules(hostMap) {
  if (!hostMap) return false;
  return Object.keys(hostMap.exactMap || {}).length > 0 || (hostMap.wildcardRules || []).length > 0;
}

function applyHostMapping(p, hostMap) {
  if (!p || !p.server) return false;

  const oldServer = String(p.server).trim();
  const newServer = resolveHost(oldServer, hostMap.exactMap, hostMap.wildcardRules);

  if (newServer && newServer.toLowerCase() !== oldServer.toLowerCase()) {
    if (!p.sni && !isIP(oldServer) && isTlsProxy(p)) {
      p.sni = oldServer;
    }
    p.server = newServer;
    return true;
  }
  return false;
}

function parseSurgeHostSection(content) {
  const exactMap = {};
  const wildcardMap = new Map();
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

    const clean = line.replace(/\s+(?:#|;|\/\/).*$/, "").trim();
    const eqIdx = clean.indexOf("=");
    if (eqIdx <= 0) continue;

    const key = clean.slice(0, eqIdx).trim().toLowerCase();
    const val = clean.slice(eqIdx + 1).trim().split(",")[0].trim().replace(/^["']|["']$/g, "").trim();

    if (
      !key ||
      !val ||
      IGNORED_HOST_KEYS.has(key) ||
      IGNORED_HOST_VALUES.has(val.toLowerCase()) ||
      /^(server:|script:|system$)/i.test(val)
    ) {
      continue;
    }

    if (key.startsWith("*.") && key.length > 2) {
      wildcardMap.set(key.slice(1), val);
    } else if (!key.includes("*")) {
      exactMap[key] = val;
    }
  }

  const wildcardRules = Array.from(wildcardMap, ([suffix, target]) => ({ suffix, target }))
    .sort((a, b) => b.suffix.length - a.suffix.length);

  return { exactMap, wildcardRules };
}

function resolveHost(host, exactMap, wildcardRules) {
  let current = String(host).trim();
  const visited = new Set([current.toLowerCase()]);

  for (let hop = 0; hop < 5; hop++) {
    const lower = current.toLowerCase();
    let next = exactMap[lower];

    if (!next && wildcardRules.length > 0) {
      for (const rule of wildcardRules) {
        if (lower.endsWith(rule.suffix) && lower.length > rule.suffix.length) {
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
  return Boolean(p.tls) || TLS_PROTOCOLS.has(String(p.type || "").toLowerCase());
}

function isIP(str) {
  return /^(\d{1,3}\.){3}\d{1,3}$/.test(str) || str.includes(":");
}
