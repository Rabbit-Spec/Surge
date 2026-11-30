/**
 * Sub-Sync Panel
 * 展示：缓存状态、节点数量、DoH/Host 条目数、最后同步时间
 * 点击按钮时通过 /v1/external_resources 触发 http://sub.sync/nodes.list 更新并轮询等待落盘
 */
const CACHE_KEY = 'SubSync_Cache';
const ERROR_KEY = 'SubSync_LastError';
const TARGET_NODES_URL = 'http://sub.sync/nodes.list';

const rawArg = typeof $argument === 'string' ? $argument : '';
const subUrl = (rawArg.split('|||')[0] || '').trim();
const isValidUrl = /^https?:\/\//i.test(subUrl);
const isButtonTrigger = typeof $trigger !== 'undefined' && $trigger === 'button';

function httpApi(method, path, body = null) {
  return new Promise(resolve => {
    if (typeof $httpAPI !== 'function') {
      return resolve({ ok: false, error: '$httpAPI 不可用' });
    }
    $httpAPI(method, path, body, res => {
      resolve({ ok: true, data: res });
    });
  });
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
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

async function refreshNodesResource() {
  if (!isValidUrl) {
    return { ok: false, message: '未填写订阅链接，请在模块参数中设置 url' };
  }

  const listRes = await httpApi('GET', '/v1/external_resources');
  if (!listRes.ok || !listRes.data || !Array.isArray(listRes.data.defines)) {
    return { ok: false, message: '无法读取外部资源列表' };
  }

  const matched = listRes.data.defines.find(item => (item && item.path) === TARGET_NODES_URL);
  if (!matched || !matched.key) {
    return { ok: false, message: '主配置未引用 http://sub.sync/nodes.list' };
  }

  const prevCache = readJsonStore(CACHE_KEY);
  const prevTs = prevCache && typeof prevCache.updatedTs === 'number' ? prevCache.updatedTs : 0;

  // 清除旧错误记录，便于轮询本次结果
  $persistentStore.write(null, ERROR_KEY);

  const postRes = await httpApi('POST', '/v1/external_resources', {
    action: 'update',
    key: matched.key,
  });

  if (!postRes.ok || (postRes.data && postRes.data.error)) {
    return {
      ok: false,
      message: (postRes.data && postRes.data.error) || '触发外部资源更新失败',
    };
  }

  // 最长轮询 18 秒（每 300ms 检查一次缓存时间戳或错误状态）
  const maxWaitMs = 18000;
  const intervalMs = 300;
  const loops = Math.ceil(maxWaitMs / intervalMs);

  for (let i = 0; i < loops; i++) {
    await delay(intervalMs);

    const latestCache = readJsonStore(CACHE_KEY);
    if (latestCache && typeof latestCache.updatedTs === 'number' && latestCache.updatedTs > prevTs) {
      return { ok: true, message: '刚刚已同步最新订阅' };
    }

    const latestErr = readJsonStore(ERROR_KEY);
    if (latestErr && latestErr.reason) {
      return { ok: false, message: latestErr.reason };
    }
  }

  return { ok: false, message: '请求超时，请检查机场订阅开关或网络' };
}

(async () => {
  let actionResult = null;
  if (isButtonTrigger) {
    actionResult = await refreshNodesResource();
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
