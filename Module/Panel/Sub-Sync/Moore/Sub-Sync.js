/**
 * Sub-Sync
 * 更新日期：2026.12.02
 * 版本：0.0.9
 * 统一处理 Surge http-request（/nodes.list、/module.sgmodule）与 Panel 面板展示
 * 固定直连请求上游订阅，拦截开关关闭时的异常响应并保护本地缓存与节点不被覆盖
 */

const CACHE_KEY = 'SubSync_Cache';
const ERROR_KEY = 'SubSync_LastError';

const MODULE_CACHE_TTL_MS = 60 * 1000;
const PANEL_NODES_DEDUP_MS = 60 * 1000;
const MODULE_NODES_DEDUP_MS = 15 * 1000;
const MAX_CACHED_NODES_CHARS = 256 * 1024;

const VALID_MERGE_MODES = new Set(['override', 'append', 'insert']);
const KNOWN_SECTIONS = new Set([
  'general',
  'proxy',
  'proxy group',
  'rule',
  'host',
  'url rewrite',
  'mitm',
  'script',
]);
const BUILTIN_POLICIES = new Set([
  'direct',
  'reject',
  'reject-tinygif',
  'reject-drop',
  'reject-no-drop',
  'reject-no-drop-tinygif',
]);
const VALID_PROXY_PROTOCOLS = new Set([
  'ss',
  'ssr',
  'custom',
  'http',
  'https',
  'socks5',
  'socks5-tls',
  'vmess',
  'vless',
  'trojan',
  'snell',
  'tuic',
  'tuic-v5',
  'hysteria2',
  'hy2',
  'wireguard',
  'ssh',
  'external',
  'anytls',
  'juicity',
  'shadow-tls',
  'mieru',
  'naive',
]);
const INVALID_HOSTS = new Set([
  '127.0.0.1',
  '0.0.0.0',
  'localhost',
  '::1',
  '[::1]',
  '::',
  '[::]',
]);
const HOST_BLACKLIST = [
  /^\*\s*=/i,
  /^localhost\s*=/i,
  /\.local\s*=/i,
  /^\*\.localhost\s*=/i,
  /^router\.asus\.com\s*=/i,
  /^sub\.sync\s*=/i,
];

const rawArg = typeof $argument === 'string' ? $argument : '';
const parts = rawArg.split('|||');
const subUrl = (parts[0] || '').trim();
const isValidUrl = (() => {
  if (!/^https?:\/\//i.test(subUrl)) return false;
  try {
    const host = new URL(subUrl).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (INVALID_HOSTS.has(host) || host.endsWith('.local')) return false;
    if (/^(10\.|127\.|0\.|169\.254\.|192\.168\.)/.test(host)) return false;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return false;
    return true;
  } catch (e) {
    return false;
  }
})();
const enableDoh = (parts[1] || 'true').trim().toLowerCase() !== 'false';
const rawMergeMode = (parts[2] || 'override').trim().toLowerCase();
const mergeMode = VALID_MERGE_MODES.has(rawMergeMode) ? rawMergeMode : 'override';
if (!VALID_MERGE_MODES.has(rawMergeMode)) {
  console.log(`警告: 无效的 merge_mode "${rawMergeMode}"，已回退为 "override"`);
}

const isHttpReq = typeof $request !== 'undefined' && $request && typeof $request.url === 'string';
const reqUrl = isHttpReq ? $request.url : '';
const isNodesReq = isHttpReq && /\/nodes\.list(?:\?.*)?$/i.test(reqUrl);
const isForceReq = isHttpReq && /[?&]force=(?:1|true)(?:&|$)/i.test(reqUrl);
const isButtonTrigger = !isHttpReq && typeof $trigger !== 'undefined' && $trigger === 'button';

function formatBeijingTime(ts = Date.now()) {
  const d = new Date(ts + 8 * 3600 * 1000);
  return d.toISOString().replace('T', ' ').slice(0, 19) + ' UTC+8';
}

function readJsonStore(key) {
  const raw = $persistentStore.read(key);
  if (!raw || typeof raw !== 'string') return null;
  try {
    return JSON.parse(raw);
  } catch (e) {
    return null;
  }
}

function recordError(reason) {
  $persistentStore.write(
    JSON.stringify({
      reason: String(reason || '未知错误'),
      at: formatBeijingTime(),
      ts: Date.now(),
    }),
    ERROR_KEY
  );
}

function clearError() {
  $persistentStore.write('', ERROR_KEY);
}

function reply(status, body, extraHeaders) {
  if (status >= 400) {
    console.log(`HTTP ${status}: ${body}`);
  }
  const headers = { 'Content-Type': 'text/plain; charset=utf-8' };
  if (extraHeaders && typeof extraHeaders === 'object') {
    for (const [k, v] of Object.entries(extraHeaders)) {
      if (v !== undefined && v !== null && v !== '') {
        headers[k] = String(v);
      }
    }
  }
  $done({
    response: {
      status,
      headers,
      body,
    },
  });
}

function getHeader(headers, name) {
  if (!headers || typeof headers !== 'object') return '';
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target && v !== undefined && v !== null) {
      return String(v);
    }
  }
  return '';
}

function buildUserAgent() {
  if (typeof $environment !== 'undefined' && $environment) {
    const sys = String($environment.system || '');
    const build = $environment['surge-build'] ? String($environment['surge-build']).trim() : '';
    if (build) {
      const platform = /mac/i.test(sys) ? 'Surge macOS' : 'Surge iOS';
      return `${platform}/${build}`;
    }
  }
  return 'Surge iOS/3350';
}

function fetchUrl(url) {
  return new Promise(resolve => {
    $httpClient.get(
      {
        url,
        policy: 'DIRECT',
        headers: { 'User-Agent': buildUserAgent() },
        timeout: 15,
      },
      (error, response, data) => {
        if (error || !response || response.status !== 200) {
          resolve({
            ok: false,
            error: error || `HTTP ${response ? response.status : '000'}`,
          });
        } else {
          resolve({
            ok: true,
            headers: response.headers || {},
            data: String(data || ''),
          });
        }
      }
    );
  });
}

function parseSections(text) {
  const sections = new Map();
  let current = '';
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line || /^(#|\/\/|;)/.test(line)) continue;
    const secMatch = /^\[([^\]]+)\](?:\s*(?:#|\/\/|;).*)?$/.exec(line);
    if (secMatch) {
      current = secMatch[1].trim().toLowerCase();
      if (!sections.has(current)) sections.set(current, []);
      continue;
    }
    if (current) {
      sections.get(current).push(line);
    }
  }
  return sections;
}

function detectNonConfigError(res, raw) {
  if (!res.ok) {
    return res.error;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return '返回内容为空';
  }
  const head = trimmed.slice(0, 512);
  if (/^(?:<!--[\s\S]*?-->\s*)*(?:<!doctype|<html|<head|<body|<script|<meta|<div|<h[1-6]|<\?xml)/i.test(head)) {
    return '返回了 HTML 网页（请检查订阅开关）';
  }
  if (/^[\[{]/.test(trimmed)) {
    try {
      JSON.parse(trimmed);
      return '返回了 JSON 响应（请检查订阅开关）';
    } catch (e) {
      // Not valid JSON, continue normal parsing
    }
  }
  return '';
}

function parseNodeCandidate(line) {
  const eqIdx = line.indexOf('=');
  if (eqIdx === -1) return { valid: false, reason: 'syntax' };
  const origName = line.slice(0, eqIdx).trim();
  const rhs = line.slice(eqIdx + 1).trim();
  if (!origName || !rhs) return { valid: false, reason: 'syntax' };

  const fields = rhs.split(',');
  const proto = fields[0].trim().toLowerCase();

  if (BUILTIN_POLICIES.has(proto)) {
    return { valid: false, reason: 'builtin' };
  }
  if (!VALID_PROXY_PROTOCOLS.has(proto)) {
    return { valid: false, reason: 'syntax' };
  }

  if (proto === 'wireguard' || proto === 'external') {
    if (fields.length < 2 || !fields[1].trim()) {
      return { valid: false, reason: 'syntax' };
    }
    return { valid: true, origName, rhs };
  }

  if (fields.length < 3) {
    return { valid: false, reason: 'syntax' };
  }
  const host = fields[1].trim().toLowerCase();
  const portStr = fields[2].trim();
  if (!host || !/^\d+$/.test(portStr)) {
    return { valid: false, reason: 'syntax' };
  }
  const port = Number(portStr);
  if (port < 1 || port > 65535) {
    return { valid: false, reason: 'syntax' };
  }
  if (INVALID_HOSTS.has(host)) {
    return { valid: false, reason: 'loopback' };
  }

  return { valid: true, origName, rhs };
}

function parseSubscription(raw, headers, url, sourceName) {
  const sections = parseSections(raw);
  const hasKnownSection = [...sections.keys()].some(name => KNOWN_SECTIONS.has(name));
  const proxySectionLines = sections.get('proxy') || [];

  let candidateLines = proxySectionLines;
  if (!candidateLines.length && !hasKnownSection) {
    candidateLines = raw
      .split('\n')
      .map(l => l.trim())
      .filter(l => l && !/^(#|\/\/|;)/.test(l));
  }

  const nodeLines = [];
  const usedNames = new Set();
  let renamedCount = 0;
  let filteredInvalidCount = 0;

  for (const line of candidateLines) {
    const parsed = parseNodeCandidate(line);
    if (!parsed.valid) {
      if (parsed.reason === 'loopback') filteredInvalidCount++;
      continue;
    }

    let finalName = parsed.origName;
    if (usedNames.has(finalName)) {
      renamedCount++;
      let idx = 2;
      while (usedNames.has(`${parsed.origName} #${idx}`)) {
        idx++;
      }
      finalName = `${parsed.origName} #${idx}`;
    }
    usedNames.add(finalName);
    nodeLines.push(`${finalName} = ${parsed.rhs}`);
  }

  const encDnsServers = [];
  const generalLines = sections.get('general') || [];
  for (const line of generalLines) {
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim().toLowerCase();
    const rawVal = line.slice(eqIdx + 1).trim();
    if (!rawVal) continue;

    const cleanVal = rawVal.replace(/^%(?:APPEND|INSERT)%\s*/i, '').trim();
    const items = cleanVal
      .split(',')
      .map(s => s.replace(/\s+#.*$/, '').trim())
      .filter(Boolean);

    if (key === 'encrypted-dns-server' || key === 'doh-server') {
      for (const item of items) {
        if (item.toLowerCase() !== 'off') {
          encDnsServers.push(item);
        }
      }
    } else if (key === 'dns-server') {
      for (const item of items) {
        if (/^(https|h3|quic|tls):\/\//i.test(item)) {
          encDnsServers.push(item);
        }
      }
    }
  }

  const hostMap = new Map();
  const hostLines = sections.get('host') || [];
  for (const line of hostLines) {
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    if (HOST_BLACKLIST.some(reg => reg.test(line))) continue;
    const hostKey = line.slice(0, eqIdx).trim().toLowerCase();
    if (hostKey && !hostMap.has(hostKey)) {
      hostMap.set(hostKey, line);
    }
  }

  if (!nodeLines.length) {
    const preview = raw.slice(0, 150).replace(/\n/g, ' ');
    const shortError =
      filteredInvalidCount > 0
        ? '上游仅返回无效/提示节点（请检查订阅开关）'
        : '未提取到任何有效节点（请检查订阅开关）';
    return {
      ok: false,
      status: 502,
      shortError,
      error: `${shortError} | 预览: ${preview}`,
    };
  }

  const dedupDoh = [...new Set(encDnsServers)];
  const dedupHosts = [...hostMap.values()];
  const userInfo = getHeader(headers, 'subscription-userinfo');
  const nowTs = Date.now();

  const cachePayload = {
    subUrl: url,
    updatedBy: sourceName,
    nodeCount: nodeLines.length,
    encDnsServers: dedupDoh,
    hosts: dedupHosts,
    userInfo: userInfo || '',
    updatedAt: formatBeijingTime(nowTs),
    updatedTs: nowTs,
  };

  if (JSON.stringify(nodeLines).length <= MAX_CACHED_NODES_CHARS) {
    cachePayload.nodeLines = nodeLines;
  }

  return {
    ok: true,
    nodeLines,
    cache: cachePayload,
    renamedCount,
    filteredInvalidCount,
  };
}

async function fetchAndStoreSubscription(url, sourceName) {
  if (!/^https?:\/\//i.test(url)) {
    return {
      ok: false,
      status: 400,
      shortError: '未填写订阅链接，请在模块参数中设置 url',
      error: '未配置有效订阅 URL，请在模块参数中填写 url',
    };
  }

  console.log(`开始直连请求机场订阅 (${sourceName})...`);
  const res = await fetchUrl(url);
  const raw = res.ok
    ? res.data.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    : '';

  const nonConfigReason = detectNonConfigError(res, raw);
  if (nonConfigReason) {
    const preview = raw.slice(0, 150).replace(/\n/g, ' ');
    return {
      ok: false,
      status: 502,
      shortError: nonConfigReason,
      error: preview
        ? `订阅拉取失败 (${nonConfigReason}) | 预览: ${preview}`
        : `订阅拉取失败 (${nonConfigReason})`,
    };
  }

  const parsed = parseSubscription(raw, res.headers, url, sourceName);
  if (!parsed.ok) {
    return parsed;
  }

  $persistentStore.write(JSON.stringify(parsed.cache), CACHE_KEY);
  clearError();

  const notes = [];
  if (parsed.renamedCount > 0) notes.push(`重命名 ${parsed.renamedCount} 个`);
  if (parsed.filteredInvalidCount > 0) notes.push(`过滤无效节点 ${parsed.filteredInvalidCount} 个`);
  const noteText = notes.length ? ` (${notes.join('，')})` : '';
  console.log(
    `订阅拉取成功: 提取节点 ${parsed.nodeLines.length} 个${noteText} | 写入缓存: DoH ${parsed.cache.encDnsServers.length} 条, Host ${parsed.cache.hosts.length} 条`
  );

  return parsed;
}

function getMatchedCache(url) {
  const parsed = readJsonStore(CACHE_KEY);
  if (
    parsed &&
    parsed.subUrl === url &&
    Array.isArray(parsed.encDnsServers) &&
    Array.isArray(parsed.hosts)
  ) {
    return parsed;
  }
  return null;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(2)} ${units[idx]}`;
}

function formatUserInfo(rawUserInfo) {
  if (!rawUserInfo || typeof rawUserInfo !== 'string') return '';
  const map = {};
  for (const part of rawUserInfo.split(/[;\s]+/)) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim().toLowerCase();
    const v = Number(part.slice(eq + 1).trim());
    if (k && Number.isFinite(v)) {
      map[k] = v;
    }
  }
  if (!(map.total > 0)) return '';
  const used = (map.upload || 0) + (map.download || 0);
  let text = `流量信息：已用 ${formatBytes(used)} / ${formatBytes(map.total)}`;
  if (map.expire > 0) {
    const expireDate = new Date(map.expire * 1000 + 8 * 3600 * 1000)
      .toISOString()
      .slice(0, 10);
    text += ` · 到期 ${expireDate}`;
  }
  return text;
}

async function handleHttpRequest() {
  if (isNodesReq) {
    const cached = !isForceReq ? getMatchedCache(subUrl) : null;
    if (cached && Array.isArray(cached.nodeLines) && cached.nodeLines.length > 0) {
      const dedupWindow =
        cached.updatedBy === 'panel' ? PANEL_NODES_DEDUP_MS : MODULE_NODES_DEDUP_MS;
      if (Date.now() - (cached.updatedTs || 0) <= dedupWindow) {
        console.log(
          `命中近期缓存 (${cached.updatedBy || 'cache'})，直接返回 ${cached.nodeLines.length} 个节点`
        );
        return reply(200, cached.nodeLines.join('\n') + '\n', {
          'Subscription-Userinfo': cached.userInfo,
        });
      }
    }

    const result = await fetchAndStoreSubscription(subUrl, 'nodes');
    if (!result.ok) {
      recordError(result.shortError || result.error);
      return reply(result.status, result.error);
    }

    console.log(`节点列表输出完成: 共返回 ${result.nodeLines.length} 个节点`);
    return reply(200, result.nodeLines.join('\n') + '\n', {
      'Subscription-Userinfo': result.cache.userInfo,
    });
  }

  let cacheData = getMatchedCache(subUrl);
  let sourceTag = '缓存';

  const isExpired =
    !cacheData || isForceReq || Date.now() - (cacheData.updatedTs || 0) > MODULE_CACHE_TTL_MS;

  if (isExpired) {
    const result = await fetchAndStoreSubscription(subUrl, 'module');
    if (result.ok) {
      cacheData = result.cache;
      sourceTag = '直连';
    } else {
      recordError(result.shortError || result.error);
      if (cacheData) {
        sourceTag = '缓存(降级)';
        console.log(`模块直连刷新失败，已降级使用本地旧缓存: ${result.shortError || result.error}`);
      } else {
        return reply(result.status, result.error);
      }
    }
  }

  const finalEncDns = cacheData.encDnsServers;
  const finalHosts = cacheData.hosts;
  const dataTime = cacheData.updatedAt || '未知';

  const prefix =
    mergeMode === 'append'
      ? '%APPEND% '
      : mergeMode === 'insert'
      ? '%INSERT% '
      : '';

  const hasDoh = enableDoh && finalEncDns.length > 0;
  const hasHost = finalHosts.length > 0;
  const dohDesc = enableDoh ? `${finalEncDns.length} 条` : '已关闭';

  const out = [
    '#!name=Sub-Sync DoH & Host',
    `#!desc=DoH: ${dohDesc} | Host: ${finalHosts.length} 条 | 来源: ${sourceTag} | 抓取: ${dataTime}`,
    '#!category=Rabbit-Spec',
  ];

  if (hasDoh) {
    out.push('', '[General]', `encrypted-dns-server = ${prefix}${finalEncDns.join(', ')}`);
  }

  if (hasHost) {
    out.push('', '[Host]', ...finalHosts);
  }

  console.log(
    `模块生成完成 (来源: ${sourceTag}) | DoH: ${dohDesc}, Host: ${finalHosts.length} 条`
  );

  out.push('');
  return reply(200, out.join('\n'));
}

async function handlePanel() {
  let actionResult = null;
  if (isButtonTrigger) {
    actionResult = await fetchAndStoreSubscription(subUrl, 'panel');
    if (!actionResult.ok) {
      recordError(actionResult.shortError || actionResult.error);
    }
  }

  const data = readJsonStore(CACHE_KEY);
  const lastErr = readJsonStore(ERROR_KEY);

  if (!data) {
    const statusText = !isValidUrl
      ? '未配置 url（请在模块参数中填写）'
      : actionResult && !actionResult.ok
      ? `同步失败（${actionResult.shortError || actionResult.error}）`
      : lastErr && lastErr.reason
      ? `同步失败（${lastErr.reason}）`
      : '无缓存（请开启订阅开关后点刷新）';

    const dohText = enableDoh ? 'DoH 0 条' : 'DoH 已关闭';
    return $done({
      title: 'Sub-Sync · 无缓存',
      content: [
        `缓存状态：${statusText}`,
        '节点数量：0 个',
        `DoH/Host 条目数：${dohText} / Host 0 条`,
        '最后同步时间：暂无',
      ].join('\n'),
      icon: 'wifi.exclamationmark',
      'icon-color': '#FF3B30',
    });
  }

  const isMatched = !isValidUrl || data.subUrl === subUrl;
  const nodeCount = typeof data.nodeCount === 'number' ? data.nodeCount : 0;
  const dohCount = Array.isArray(data.encDnsServers) ? data.encDnsServers.length : 0;
  const hostCount = Array.isArray(data.hosts) ? data.hosts.length : 0;
  const updatedAt = data.updatedAt || '未知';
  const hasRecentErr =
    lastErr && lastErr.reason && (!data.updatedTs || (lastErr.ts || 0) >= data.updatedTs);

  let cacheStateText = isMatched ? '已缓存' : '已缓存（URL 已变更，请刷新）';
  let titleText = isMatched ? 'Sub-Sync · 已缓存' : 'Sub-Sync · 待同步';
  let iconName = isMatched ? 'server.rack' : 'exclamationmark.icloud.fill';
  let iconColor = isMatched ? '#34C759' : '#FF9500';

  if (actionResult) {
    if (actionResult.ok) {
      cacheStateText = '已缓存（刚刚已同步最新缓存）';
      titleText = 'Sub-Sync · 同步成功';
      iconName = 'server.rack';
      iconColor = '#34C759';
    } else {
      cacheStateText = `刷新失败（${actionResult.shortError || actionResult.error}）`;
      titleText = 'Sub-Sync · 刷新失败';
      iconName = 'wifi.exclamationmark';
      iconColor = '#FF3B30';
    }
  } else if (!isValidUrl) {
    cacheStateText = '已缓存（当前参数 url 未配置）';
    titleText = 'Sub-Sync · 参数未填';
    iconName = 'exclamationmark.icloud.fill';
    iconColor = '#FF9500';
  } else if (hasRecentErr) {
    cacheStateText = `上次同步失败（${lastErr.reason}）`;
    titleText = 'Sub-Sync · 沿用缓存';
    iconName = 'exclamationmark.triangle.fill';
    iconColor = '#FF9500';
  }

  const dohText = enableDoh ? `${dohCount} 条` : `已关闭(上游 ${dohCount} 条)`;
  const contentLines = [
    `缓存状态：${cacheStateText}`,
    `节点数量：${nodeCount} 个`,
    `DoH/Host 条目数：DoH ${dohText} / Host ${hostCount} 条`,
  ];

  const userInfoLine = formatUserInfo(data.userInfo);
  if (userInfoLine) {
    contentLines.push(userInfoLine);
  }
  contentLines.push(`最后同步时间：${updatedAt}`);

  $done({
    title: titleText,
    content: contentLines.join('\n'),
    icon: iconName,
    'icon-color': iconColor,
  });
}

(async () => {
  try {
    if (isHttpReq) {
      await handleHttpRequest();
    } else {
      await handlePanel();
    }
  } catch (err) {
    const msg = err && err.message ? err.message : String(err || '未知异常');
    console.log(`脚本运行异常: ${msg}`);
    if (isHttpReq) {
      reply(500, `Sub-Sync 脚本异常: ${msg}`);
    } else {
      $done({
        title: 'Sub-Sync · 脚本异常',
        content: `运行异常：${msg}`,
        icon: 'xmark.octagon.fill',
        'icon-color': '#FF3B30',
      });
    }
  }
})();
