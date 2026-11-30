/**
 * Sub-Sync Panel
 * 展示：缓存状态、节点数量、DoH/Host 条目数、最后同步时间
 * 点击按钮时直连拉取订阅并更新本地缓存（SubSync_Cache）
 */
const CACHE_KEY = 'SubSync_Cache';
const ERROR_KEY = 'SubSync_LastError';

const rawArg = typeof $argument === 'string' ? $argument : '';
const subUrl = (rawArg.split('|||')[0] || '').trim();
const isValidUrl = /^https?:\/\//i.test(subUrl);
const isButtonTrigger = typeof $trigger !== 'undefined' && $trigger === 'button';

function formatBeijingTime() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return d.toISOString().replace('T', ' ').slice(0, 19) + ' UTC+8';
}

function readJsonStore(key) {
  const raw = $persistentStore.read(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (e) {
    return null;
  }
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

async function syncSubscriptionDirectly(url) {
  if (!isValidUrl) {
    return { ok: false, message: '未填写订阅链接，请在模块参数中设置 url' };
  }

  const res = await fetchUrl(url);
  const raw = res.ok ? res.data.replace(/\r\n/g, '\n').replace(/\r/g, '\n') : '';
  const isHtml = /<html|<!doctype/i.test(raw);

  if (!res.ok || !raw.trim() || isHtml) {
    const reason = !res.ok
      ? res.error
      : !raw.trim()
      ? '返回内容为空'
      : '返回了 HTML 网页（请检查订阅开关）';
    return { ok: false, message: reason };
  }

  const hasGeneral = /^\[General\]/im.test(raw);
  let lines = extractSection(raw, 'Proxy');
  if (!lines.length && !hasGeneral) {
    lines = raw.split('\n').map(l => l.trim()).filter(l => l && !/^(#|\/\/|;)/.test(l));
  }

  const validLines = lines.filter(l => l.includes('=') && !/^\s*(DIRECT|REJECT)\s*=/i.test(l));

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

  if (!hasGeneral && !validLines.length) {
    return { ok: false, message: '未识别到有效的 Surge 配置或节点' };
  }

  const dedupDoh = [...new Set(encDnsServers)];
  const dedupHosts = [...hostMap.values()];

  const cachePayload = {
    subUrl: url,
    nodeCount: validLines.length,
    encDnsServers: dedupDoh,
    hosts: dedupHosts,
    updatedAt: formatBeijingTime(),
    updatedTs: Date.now(),
  };

  $persistentStore.write(JSON.stringify(cachePayload), CACHE_KEY);
  $persistentStore.write(null, ERROR_KEY);

  return { ok: true, message: '刚刚已同步最新缓存' };
}

(async () => {
  let actionResult = null;
  if (isButtonTrigger) {
    actionResult = await syncSubscriptionDirectly(subUrl);
  }

  const data = readJsonStore(CACHE_KEY);
  const lastErr = readJsonStore(ERROR_KEY);

  if (!data) {
    const statusText = !isValidUrl
      ? '未配置 url（请在模块参数中填写）'
      : actionResult && !actionResult.ok
      ? `同步失败（${actionResult.message}）`
      : lastErr && lastErr.reason
      ? `同步失败（${lastErr.reason}）`
      : '无缓存（请开启订阅开关后点刷新）';

    return $done({
      title: 'Sub-Sync · 无缓存',
      content: [
        `缓存状态：${statusText}`,
        '节点数量：0 个',
        'DoH/Host 条目数：DoH 0 条 / Host 0 条',
        '最后同步时间：暂无',
      ].join('\n'),
      icon: 'exclamationmark.triangle.fill',
      'icon-color': '#FF9500',
    });
  }

  const isMatched = !isValidUrl || data.subUrl === subUrl;
  const nodeCount = typeof data.nodeCount === 'number' ? data.nodeCount : 0;
  const dohCount = Array.isArray(data.encDnsServers) ? data.encDnsServers.length : 0;
  const hostCount = Array.isArray(data.hosts) ? data.hosts.length : 0;
  const updatedAt = data.updatedAt || '未知';

  let cacheStateText = isMatched ? '已缓存' : '已缓存（URL 已变更，请刷新）';
  let titleText = isMatched ? 'Sub-Sync · 已缓存' : 'Sub-Sync · 待同步';
  let iconName = isMatched ? 'checkmark.shield.fill' : 'exclamationmark.shield.fill';
  let iconColor = isMatched ? '#34C759' : '#FF9500';

  if (actionResult) {
    if (actionResult.ok) {
      cacheStateText = `已缓存（${actionResult.message}）`;
      titleText = 'Sub-Sync · 同步成功';
      iconName = 'checkmark.shield.fill';
      iconColor = '#34C759';
    } else {
      cacheStateText = `刷新失败（${actionResult.message}）`;
      titleText = 'Sub-Sync · 刷新失败';
      iconName = 'exclamationmark.triangle.fill';
      iconColor = '#FF3B30';
    }
  } else if (!isValidUrl) {
    cacheStateText = '已缓存（当前参数 url 未配置）';
    titleText = 'Sub-Sync · 参数未填';
    iconName = 'exclamationmark.shield.fill';
    iconColor = '#FF9500';
  }

  $done({
    title: titleText,
    content: [
      `缓存状态：${cacheStateText}`,
      `节点数量：${nodeCount} 个`,
      `DoH/Host 条目数：DoH ${dohCount} 条 / Host ${hostCount} 条`,
      `最后同步时间：${updatedAt}`,
    ].join('\n'),
    icon: iconName,
    'icon-color': iconColor,
  });
})();
