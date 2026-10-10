<script setup>
import { computed, ref } from 'vue'

const props = defineProps({ run: Object })
const emit = defineEmits(['plot'])
const fetchNote = ref('')
const COLORS = ['#3CE6B0', '#57D7FF', '#FFC65C', '#FF7A90', '#B48BFF']
let colorIdx = 0

const outputs = computed(() => props.run?.result?.outputs || null)
const pretty = computed(() => outputs.value ? JSON.stringify(outputs.value, null, 2) : '')

/** 扫描 outputs：内联 GeoJSON 直接可上图；路径型产物走节点 /artifact 受控出口。 */
const inlineGeo = computed(() => {
  const found = []
  const walk = (v, key) => {
    if (v && typeof v === 'object') {
      if (v.type === 'FeatureCollection' || v.type === 'Feature') found.push({ key, geojson: v })
      else for (const [k, sub] of Object.entries(v)) walk(sub, `${key}.${k}`)
    }
  }
  if (outputs.value) walk(outputs.value, 'outputs')
  return found
})
const pathArtifacts = computed(() => {
  const found = []
  const walk = (v, key) => {
    if (typeof v === 'string' && /\.(geojson|html|csv|json|tif|tiff)$/i.test(v)) found.push({ key, path: v })
    else if (v && typeof v === 'object') for (const [k, sub] of Object.entries(v)) walk(sub, `${key}.${k}`)
  }
  if (outputs.value) walk(outputs.value, 'outputs')
  return found
})

function plotInline(item) {
  const color = COLORS[colorIdx++ % COLORS.length]
  emit('plot', { geojson: item.geojson, name: item.key, color })
}

async function fetchArtifact(item) {
  fetchNote.value = ''
  const base = String(props.run?.baseUrl || '/node').replace(/\/$/, '')
  try {
    const res = await fetch(`${base}/artifact?path=${encodeURIComponent(item.path)}`)
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      fetchNote.value = `拉取失败（HTTP ${res.status}）：${body.error || '节点未提供 /artifact（SDK 过旧？）或路径越界'}`
      return
    }
    if (/\.geojson$/i.test(item.path)) {
      const fc = await res.json()
      emit('plot', { geojson: fc, name: item.key, color: COLORS[colorIdx++ % COLORS.length] })
      fetchNote.value = `${item.key} 已上图`
    } else {
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      window.open(url, '_blank')
      fetchNote.value = `${item.key} 已在新标签打开`
    }
  } catch (e) {
    fetchNote.value = `拉取失败：${e.message}`
  }
}
</script>

<template>
  <section class="panel wrap">
    <h3>运行结果</h3>
    <p v-if="!run" class="dim">选一个技能，填参数，执行。</p>
    <p v-else-if="run.busy" class="dim">执行中…（<span class="mono">{{ run.skill }}</span>）</p>

    <template v-else-if="run && !run.ok">
      <p class="errhead">✗ {{ run.skill }} 失败</p>
      <p v-if="run.error.code" class="dim">错误码 <span class="mono">{{ run.error.code }}</span>
        <span v-if="run.error.hint"> · {{ run.error.hint }}</span></p>
      <p class="msg">{{ run.error.message }}</p>
      <pre v-if="run.error.data" class="json">{{ JSON.stringify(run.error.data, null, 2) }}</pre>
    </template>

    <template v-else-if="run">
      <p class="okhead">✓ <span class="mono">{{ run.skill }}</span>
        <span class="dim"> · {{ run.result?.executed_by || 'node' }}</span></p>
      <div v-for="g in inlineGeo" :key="g.key" class="row">
        <button class="primary" @click="plotInline(g)">🗺 上图：{{ g.key }}</button>
      </div>
      <div v-for="a in pathArtifacts" :key="a.key" class="row">
        <span class="mono dim path" :title="a.path">{{ a.key }}</span>
        <button @click="fetchArtifact(a)">从节点拉取</button>
      </div>
      <p v-if="fetchNote" class="dim note">{{ fetchNote }}</p>
      <pre class="json">{{ pretty }}</pre>
    </template>
  </section>
</template>

<style scoped>
.wrap { padding: 12px 14px; }
.okhead { color: var(--teal); margin: 2px 0 8px; }
.errhead { color: var(--rose); margin: 2px 0 4px; font-weight: 600; }
.msg { margin: 4px 0; font-size: 13px; }
.row { display: flex; align-items: center; gap: 8px; margin: 6px 0; flex-wrap: wrap; }
.path { font-size: 11.5px; max-width: 170px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.note { font-size: 12px; margin: 4px 0; }
.json { background: #0A1420; border: 1px solid var(--line); border-radius: 9px; padding: 9px;
  font-size: 12px; max-height: 46vh; overflow: auto; white-space: pre-wrap; word-break: break-all; }
</style>
