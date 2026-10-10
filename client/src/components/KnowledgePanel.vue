<script setup>
/** GeoKG 知识库面板（知识类插件）：接 GeoKG 服务做检索。
 *  服务契约：GET {base}/search?q=... → {results: [{id, title, summary, score?}]}
 *  未配置端点时**明示**为未连接，不显示假结果。 */
import { onMounted, ref } from 'vue'

const LS = 'gnx.geokg'
const base = ref('')
const query = ref('')
const results = ref([])
const state = ref('idle')   // idle | busy | error | ok
const error = ref('')

onMounted(() => {
  try { base.value = JSON.parse(localStorage.getItem(LS) || '{}').base || '' } catch { /* 默认空 */ }
})
function save() { localStorage.setItem(LS, JSON.stringify({ base: base.value })) }

async function search() {
  save()
  if (!base.value) { state.value = 'error'; error.value = '未配置 GeoKG 服务端点'; return }
  state.value = 'busy'; error.value = ''
  try {
    const res = await fetch(`${base.value.replace(/\/$/, '')}/search?q=${encodeURIComponent(query.value)}`)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const d = await res.json()
    results.value = d.results || []
    state.value = 'ok'
  } catch (e) {
    state.value = 'error'
    error.value = `${e.message}（提示：跨域需服务端允许本站来源；契约见面板顶部注释）`
  }
}
</script>

<template>
  <aside class="kg panel">
    <div class="head">
      <h3>GeoKG 知识库 <span class="dim">（插件）</span></h3>
    </div>
    <div class="conf">
      <label>服务端点 <input v-model="base" class="mono" placeholder="http://127.0.0.1:8801" @change="save" /></label>
      <p class="dim note">契约：GET /search?q=… → {results:[{id,title,summary}]}；未配置即明示未连接。</p>
    </div>
    <div class="composer">
      <input v-model="query" placeholder="查知识…（Enter）" @keyup.enter="search" />
      <button class="primary" :disabled="state === 'busy'" @click="search">检索</button>
    </div>
    <p v-if="state === 'error'" class="errline">{{ error }}</p>
    <ul v-else-if="results.length" class="hits">
      <li v-for="r in results" :key="r.id">
        <strong>{{ r.title || r.id }}</strong>
        <span class="dim">{{ r.summary }}</span>
      </li>
    </ul>
    <p v-else-if="state === 'ok'" class="dim note">没有命中。</p>
  </aside>
</template>

<style scoped>
.kg { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px;
  width: 360px; max-width: 92vw; max-height: 70vh; }
.head h3 { margin: 0; font-size: 13px; color: var(--cyan); }
.conf label { display: block; font-size: 12px; color: var(--dim); }
.conf input { width: 100%; margin-top: 4px; }
.note { font-size: 11.5px; margin: 4px 0 0; }
.composer { display: flex; gap: 8px; }
.composer input { flex: 1; }
.hits { list-style: none; margin: 0; padding: 0; overflow: auto; display: flex;
  flex-direction: column; gap: 6px; }
.hits li { border: 1px solid var(--line); border-radius: 8px; padding: 6px 8px; font-size: 12.5px;
  display: flex; flex-direction: column; }
.errline { color: var(--rose); font-size: 12px; margin: 0; }
</style>
