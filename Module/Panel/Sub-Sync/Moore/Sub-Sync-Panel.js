/**
 * Sub-Sync Panel
 * 仅展示：缓存状态、节点数量、DoH/Host 条目数、最后同步时间
 * 仅在手动点击 Panel 按钮（$trigger === 'button'）时查找 http://sub.sync/nodes.list 对应 key 并触发刷新
 */
const CACHE_KEY = 'SubSync_Cache';
const TARGET_NODES_URL = 'http://sub.sync/nodes.list';
const rawArg = typeof $argument === 'string' ? $argument : '';
const subUrl = (rawArg.split('|||')[0] || '').trim();
const isButtonTrigger = typeof $trigger !== 'undefined' && $trigger === 'button';

function getExternalResources() {
  return new Promise(resolve => {
    if (typeof $httpAPI !== 'function') {
      return resolve({ ok: false, error: '$httpAPI 不可用' });
    }
    $httpAPI('GET', '/v1/external_resources', null, res => {
      resolve({ ok: true, data: res });
    });
  });
}

function postExternalResources(body) {
  return new Promise(resolve => {
    if (typeof $httpAPI !== 'function') {
      return resolve({ ok: false, error: '$httpAPI 不可用' });
    }
    $httpAPI('POST', '/v1/external_resources', body, res => {
      resolve({ ok: true, data: res });
    });
  });
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function refreshNodesResource() {
  const res = await getExternalResources();
  if (!res.ok || !res.data || !Array.isArray(res.data.defines)) {
    return;
  }

  const matched = res.data.defines.find(item => (item && item.path) === TARGET_NODES_URL);
  if (!matched || !matched.key) {
    return;
  }

  await postExternalResources({
    action: 'update',
    key: matched.key,
  });

  await delay(1500);
}

(async () => {
  if (isButtonTrigger) {
    await refreshNodesResource();
  }

  const cachedRaw = $persistentStore.read(CACHE_KEY);
  if (!cachedRaw) {
    return $done({
      title: 'Sub-Sync',
      content: [
        '缓存状态：无缓存',
        '节点数量：0 个',
        'DoH/Host 条目数：DoH 0 条 / Host 0 条',
        '最后同步时间：暂无',
      ].join('\n'),
      icon: 'arrow.triangle.2.circlepath.circle',
      'icon-color': '#FF9500',
    });
  }

  let data = null;
  try {
    data = JSON.parse(cachedRaw);
  } catch (e) {
    return $done({
      title: 'Sub-Sync',
      content: [
        '缓存状态：缓存异常',
        '节点数量：0 个',
        'DoH/Host 条目数：DoH 0 条 / Host 0 条',
        '最后同步时间：未知',
      ].join('\n'),
      icon: 'exclamationmark.triangle.fill',
      'icon-color': '#FF3B30',
    });
  }

  const isMatched = !subUrl || data.subUrl === subUrl;
  const nodeCount = typeof data.nodeCount === 'number' ? data.nodeCount : 0;
  const dohCount = Array.isArray(data.encDnsServers) ? data.encDnsServers.length : 0;
  const hostCount = Array.isArray(data.hosts) ? data.hosts.length : 0;
  const updatedAt = data.updatedAt || '未知';

  $done({
    title: 'Sub-Sync',
    content: [
      `缓存状态：${isMatched ? '已缓存' : '已缓存（URL 已变更）'}`,
      `节点数量：${nodeCount} 个`,
      `DoH/Host 条目数：DoH ${dohCount} 条 / Host ${hostCount} 条`,
      `最后同步时间：${updatedAt}`,
    ].join('\n'),
    icon: isMatched ? 'checkmark.shield.fill' : 'exclamationmark.shield.fill',
    'icon-color': isMatched ? '#34C759' : '#FF9500',
  });
})();
