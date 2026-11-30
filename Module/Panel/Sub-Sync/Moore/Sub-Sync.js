/**
 * Sub-Sync
 * 更新日期：2026.11.30
 * 版本：0.0.7
 * 同步单个机场的节点与 DoH/Host 模块
 * 不覆盖主配置 dns-server；若上游无加密 DNS，自动略过 [General] 仅保留 [Host]
 */
const rawArg = typeof $argument === 'string' ? $argument : '';
const parts = rawArg.split('|||');
const subUrl = (parts[0] || '').trim();
const enableDoh = (parts[1] || 'true').trim().toLowerCase() !== 'false';
const mergeMode = (parts[2] || 'override').trim().toLowerCase(); // override | append | insert

const CACHE_KEY = 'SubSync_Cache';
const ERROR_KEY = 'SubSync_LastError';
const reqUrl = ($request && $request.url) || '';
const isNodesReq = /\/nodes\.list$/i.test(reqUrl);

function recordError(reason) {
  $persistentStore.write(
    JSON.stringify({
      reason,
      at: formatBeijingTime(),
      ts: Date.now(),
    }),
    ERROR_KEY
  );
}

function clearError() {
  $persistentStore.write(null, ERROR_KEY);
}

function reply(status, body) {
  if (status >= 400) {
    console.log(`HTTP ${status}: ${body}`);
    recordError(body);
  }
  $done({
    response: {
      status,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      body,
    },
  });
}

function formatBeijingTime() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return d.toISOString().replace('T', ' ').slice(0, 19) + ' UTC+8';
}

function fetchUrl(url) {
  return new Promise(resolve => {
    $httpClient.get(
      {
        url,
        policy: 'DIRECT',
        headers: { 'User-Agent': 'Surge iOS/3350' },
        timeout: 15,
      },
      (error, response, data) => {
        if (error || !response || response.status !== 200) {
          resolve({ ok: false, error: error || `HTTP ${response ? response.status : '000'}` });
        } else {
          resolve({ ok: true, data: String(data || '') });
        }
      }
    );
  });
}

function extractSection(text, sectionName) {
  const regex = new RegExp(`^\\[${sectionName}\\](?:\\s*(?:#|\\/\\/|;).*)?$`, 'im');
  const match = regex.exec(text);
  if (!match) return [];
  const start = match.index + match[0].length;
  const rest = text.slice(start);
  const nextSection = /^\[[^\]]+\](?:\s*(?:#|\/\/|;).*)?$/m.exec(rest);
  const body = nextSection ? rest.slice(0, nextSection.index) : rest;
  return body
    .split('\n')
    .map(line => line.trim())
    .filter(line => line && !/^(#|\/\/|;)/.test(line));
}

async function fetchAndStoreSubscription(url) {
  if (!/^https?:\/\//i.test(url)) {
    return { ok: false, status: 400, error: '未配置有效订阅 URL，请在模块参数中填写 url' };
  }

  console.log(`开始直连请求机场订阅 (${isNodesReq ? '节点更新' : '模块冷启动/变更拉取'})...`);
  const res = await fetchUrl(url);
  const raw = res.ok ? res.data.replace(/\r\n/g, '\n').replace(/\r/g, '\n') : '';
  const isHtml = /<html|<!doctype/i.test(raw);

  if (!res.ok || !raw.trim() || isHtml) {
    const reason = !res.ok
      ? res.error
      : !raw.trim()
      ? '返回内容为空'
      : '返回了 HTML 网页（请检查订阅开关）';
    const preview = raw.slice(0, 150).replace(/\n/g, ' ');
    return {
      ok: false,
      status: 502,
      shortError: reason,
      error: `订阅拉取失败 (${reason}) | 预览: ${preview}`,
    };
  }

  const hasGeneral = /^\[General\]/im.test(raw);
  let lines = extractSection(raw, 'Proxy');
  if (!lines.length && !hasGeneral) {
    lines = raw.split('\n').map(l => l.trim()).filter(l => l && !/^(#|\/\/|;)/.test(l));
  }

  const validLines = lines.filter(l => l.includes('=') && !/^\s*(DIRECT|REJECT)\s*=/i.test(l));
  const nodeLines = [];
  const nameCounter = new Map();
  let renamedCount = 0;

  for (const line of validLines) {
    const eqIdx = line.indexOf('=');
    const origName = line.slice(0, eqIdx).trim();
    const rhs = line.slice(eqIdx + 1).trim();
    const count = nameCounter.get(origName) || 0;
    nameCounter.set(origName, count + 1);
    if (count > 0) renamedCount++;
    const finalName = count === 0 ? origName : `${origName} #${count + 1}`;
    nodeLines.push(`${finalName} = ${rhs}`);
  }

  const hostBlacklist = [
    /^\*\s*=/i,
    /^localhost\s*=/i,
    /\.local\s*=/i,
    /^router\.asus\.com\s*=/i,
    /^sub\.sync\s*=/i,
  ];

  const encDnsServers = [];
  const hostMap = new Map();

  if (hasGeneral) {
    for (const line of extractSection(raw, 'General')) {
      const eqIdx = line.indexOf('=');
      if (eqIdx === -1) continue;
      const key = line.slice(0, eqIdx).trim().toLowerCase();
      const val = line.slice(eqIdx + 1).trim();
      if (!val) continue;

      if (key === 'encrypted-dns-server' || key === 'doh-server') {
        val.split(',').map(s => s.trim()).filter(Boolean).forEach(item => {
          if (item.toLowerCase() !== 'off') encDnsServers.push(item);
        });
      } else if (key === 'dns-server') {
        val.split(',').map(s => s.trim()).filter(Boolean).forEach(item => {
          if (/^(https?|h3|quic|tls|tcp):\/\//i.test(item)) {
            encDnsServers.push(item);
          }
        });
      }
    }

    for (const line of extractSection(raw, 'Host')) {
      const eqIdx = line.indexOf('=');
      if (eqIdx === -1) continue;
      if (hostBlacklist.some(reg => reg.test(line))) continue;
      const hostKey = line.slice(0, eqIdx).trim().toLowerCase();
      if (hostKey && !hostMap.has(hostKey)) {
        hostMap.set(hostKey, line);
      }
    }
  }

  if (!hasGeneral && !nodeLines.length) {
    const preview = raw.slice(0, 150).replace(/\n/g, ' ');
    return {
      ok: false,
      status: 502,
      shortError: '未识别到有效配置或节点',
      error: `未识别到有效的 Surge 配置或节点 | 预览: ${preview}`,
    };
  }

  const dedupDoh = [...new Set(encDnsServers)];
  const dedupHosts = [...hostMap.values()];

  const cachePayload = {
    subUrl: url,
    nodeCount: nodeLines.length,
    encDnsServers: dedupDoh,
    hosts: dedupHosts,
    updatedAt: formatBeijingTime(),
    updatedTs: Date.now(),
  };
  $persistentStore.write(JSON.stringify(cachePayload), CACHE_KEY);
  clearError();

  const renameNote = renamedCount > 0 ? ` (含 ${renamedCount} 个重名节点自动编号)` : '';
  console.log(`订阅拉取成功: 提取节点 ${nodeLines.length} 个${renameNote} | 写入缓存: DoH ${dedupDoh.length} 条, Host ${dedupHosts.length} 条`);

  return { ok: true, nodeLines, cache: cachePayload, rawPreview: raw.slice(0, 150).replace(/\n/g, ' ') };
}

(async () => {
  // ========== 分支 1：更新节点并刷新本地缓存 ==========
  if (isNodesReq) {
    const result = await fetchAndStoreSubscription(subUrl);
    if (!result.ok) {
      recordError(result.shortError || result.error);
      return reply(result.status, result.error);
    }
    if (!result.nodeLines.length) {
      recordError('未提取到任何有效节点');
      return reply(502, `未提取到任何有效节点，已保留本地缓存 | 预览: ${result.rawPreview}`);
    }
    console.log(`节点列表输出完成: 共返回 ${result.nodeLines.length} 个节点`);
    return reply(200, result.nodeLines.join('\n') + '\n');
  }

  // ========== 分支 2：生成模块 B（有匹配缓存读缓存，无缓存降级拉取） ==========
  let cacheData = null;
  let sourceTag = '缓存';

  const cachedRaw = $persistentStore.read(CACHE_KEY);
  if (cachedRaw) {
    try {
      const parsed = JSON.parse(cachedRaw);
      if (parsed && parsed.subUrl === subUrl && Array.isArray(parsed.encDnsServers) && Array.isArray(parsed.hosts)) {
        cacheData = parsed;
      }
    } catch (e) {
      cacheData = null;
    }
  }

  if (!cacheData) {
    const result = await fetchAndStoreSubscription(subUrl);
    if (!result.ok) {
      recordError(result.shortError || result.error);
      return reply(result.status, result.error);
    }
    cacheData = result.cache;
    sourceTag = '直连';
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

  const out = [
    '#!name=Sub-Sync DoH & Host',
    `#!desc=DoH: ${hasDoh ? finalEncDns.length : 0} 条 | Host: ${finalHosts.length} 条 | 来源: ${sourceTag} | 抓取: ${dataTime}`,
    '#!category=Rabbit-Spec',
  ];

  if (hasDoh) {
    out.push('', '[General]', `encrypted-dns-server = ${prefix}${finalEncDns.join(', ')}`);
  }

  if (hasHost) {
    out.push('', '[Host]', ...finalHosts);
  }

  console.log(`模块生成完成 (来源: ${sourceTag}) | DoH: ${hasDoh ? finalEncDns.length : 0} 条, Host: ${finalHosts.length} 条`);

  out.push('');
  return reply(200, out.join('\n'));
})();
