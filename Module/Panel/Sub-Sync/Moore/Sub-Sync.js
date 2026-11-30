/**
 * Sub-Sync: Surge http-request
 * 同步单个机场的节点 (/nodes.list) 与 DoH/Host 模块 (/module.sgmodule)
 * 不覆盖主配置 dns-server；若上游无加密 DNS，自动略过 [General] 仅保留 [Host]
 */
const rawArg = typeof $argument === 'string' ? $argument : '';
const parts = rawArg.split('|||');
const subUrl = (parts[0] || '').trim();
const enableDoh = (parts[1] || 'true').trim().toLowerCase() !== 'false';
const mergeMode = (parts[2] || 'override').trim().toLowerCase(); // override | append | insert

const reqUrl = ($request && $request.url) || '';
const isNodesReq = /\/nodes\.list$/i.test(reqUrl);

function reply(status, body) {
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
  const regex = new RegExp(`^\\[${sectionName}\\]\\s*$`, 'im');
  const match = regex.exec(text);
  if (!match) return [];
  const start = match.index + match[0].length;
  const rest = text.slice(start);
  const nextSection = /^\[[^\]]+\]\s*$/m.exec(rest);
  const body = nextSection ? rest.slice(0, nextSection.index) : rest;
  return body
    .split('\n')
    .map(line => line.trim())
    .filter(line => line && !/^(#|\/\/|;)/.test(line));
}

(async () => {
  if (!/^https?:\/\//i.test(subUrl)) {
    return reply(400, '未配置有效的订阅 URL，请在 Sub-Sync 模块参数中填写 url');
  }

  const res = await fetchUrl(subUrl);
  const raw = res.ok ? res.data.replace(/\r\n/g, '\n').replace(/\r/g, '\n') : '';
  const isHtml = /<html|<!doctype/i.test(raw);

  // ========== 分支 1：输出 /nodes.list ==========
  if (isNodesReq) {
    if (!res.ok || !raw.trim() || isHtml) {
      const preview = raw.slice(0, 150).replace(/\n/g, ' ');
      return reply(502, `订阅拉取失败 (${res.error || (isHtml ? '返回了HTML网页' : '返回内容为空')}) | 预览: ${preview}`);
    }

    let lines = extractSection(raw, 'Proxy');
    if (!lines.length && !/\[General\]/i.test(raw)) {
      lines = raw.split('\n').map(l => l.trim()).filter(l => l && !/^(#|\/\/|;)/.test(l));
    }

    const validLines = lines.filter(l => l.includes('=') && !/^\s*(DIRECT|REJECT)\s*=/i.test(l));
    if (!validLines.length) {
      return reply(502, '未提取到任何有效节点，已保留本地缓存');
    }

    const nodeLines = [];
    const nameCounter = new Map();
    for (const line of validLines) {
      const eqIdx = line.indexOf('=');
      const origName = line.slice(0, eqIdx).trim();
      const rhs = line.slice(eqIdx + 1).trim();
      const count = nameCounter.get(origName) || 0;
      nameCounter.set(origName, count + 1);
      const finalName = count === 0 ? origName : `${origName} #${count + 1}`;
      nodeLines.push(`${finalName} = ${rhs}`);
    }

    return reply(200, nodeLines.join('\n') + '\n');
  }

  // ========== 分支 2：输出 /module.sgmodule（仅 DoH & Host，不覆盖 dns-server） ==========
  const hasGeneral = /\[General\]/i.test(raw);
  if (!res.ok || !raw.trim() || !hasGeneral || isHtml) {
    const reason = !res.ok
      ? res.error
      : !raw.trim()
      ? '返回内容为空'
      : isHtml
      ? '返回了HTML网页'
      : '未找到[General]分段';
    const preview = raw.slice(0, 150).replace(/\n/g, ' ');
    return reply(502, `订阅校验失败 (${reason}) | 响应前150字: ${preview}`);
  }

  const hostBlacklist = [
    /^\*\s*=/i,
    /^localhost\s*=/i,
    /\.local\s*=/i,
    /^router\.asus\.com\s*=/i,
    /^sub\.sync\s*=/i,
  ];

  const encDnsServers = [];
  if (enableDoh) {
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
  }

  const hostMap = new Map();
  for (const line of extractSection(raw, 'Host')) {
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    if (hostBlacklist.some(reg => reg.test(line))) continue;
    const hostKey = line.slice(0, eqIdx).trim().toLowerCase();
    if (hostKey && !hostMap.has(hostKey)) {
      hostMap.set(hostKey, line);
    }
  }

  const finalEncDns = [...new Set(encDnsServers)];
  const finalHosts = [...hostMap.values()];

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
    `#!desc=DoH: ${hasDoh ? finalEncDns.length : 0} 条 | Host: ${finalHosts.length} 条 | 更新: ${formatBeijingTime()}`,
  ];

  if (hasDoh) {
    out.push('', '[General]', `encrypted-dns-server = ${prefix}${finalEncDns.join(', ')}`);
  }

  if (hasHost) {
    out.push('', '[Host]', ...finalHosts);
  }

  out.push('');
  return reply(200, out.join('\n'));
})();
