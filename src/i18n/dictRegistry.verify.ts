import assert from 'node:assert/strict';

Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: { getItem: () => 'zh', setItem: () => undefined },
});
Object.defineProperty(globalThis, 'document', {
  configurable: true,
  value: { documentElement: { lang: 'zh-CN' } },
});

const { ensureLocaleDict, setLocale, t, tData } = await import('./locale.ts');
const { EN } = await import('./dict/en');
const { ZH_DATA } = await import('./dict/zh');
const EN_DATA = (await import('./dict/en/templates-data')).default;

{
  setLocale('en');
  assert.equal(t('导出'), '导出');
  assert.equal(tData('Bar Chart - Annual Sales'), 'Bar Chart - Annual Sales');
}

{
  await ensureLocaleDict('en');
  const key = Object.keys(EN)[0]!;
  assert.equal(t(key), EN[key]);
  assert.equal(t('这个键不存在于任何词典'), '这个键不存在于任何词典');
  const dataKey = Object.keys(EN_DATA)[0]!;
  assert.equal(tData(dataKey), EN_DATA[dataKey]);
}

{
  setLocale('zh');
  await ensureLocaleDict('zh');
  const key = Object.keys(EN)[0]!;
  assert.equal(t(key), key);
  const dataKey = Object.keys(ZH_DATA)[0]!;
  assert.equal(tData(dataKey), ZH_DATA[dataKey]);
  assert.equal(t('已选 {n} 项', { n: 3 }), '已选 3 项');
}

console.log('dictRegistry.verify: ok');
