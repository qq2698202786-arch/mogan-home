<script setup>
import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { createRenderer, listRenderers } from '../lib/renderers/index.js'

const props = defineProps({ layers: Array })
const emit = defineEmits(['remove-layer'])
const box = ref(null)
const renderer = shallowRef(null)
const engineError = ref('')
const engines = listRenderers()
const engineId = ref(engines[0]?.id || '')

let bootPromise = null
async function boot(id) {
  engineError.value = ''
  renderer.value?.destroy?.()
  renderer.value = null
  bootPromise = createRenderer(id, box.value).then((inst) => {
    renderer.value = inst
    console.info('[mapview] 渲染器就绪:', id)
    return inst
  }).catch((e) => {
    engineError.value = `渲染器 ${id} 启动失败：${e.message}`
    console.error('[mapview] 启动失败:', id, e.message)
    return null
  })
  return bootPromise
}
onMounted(() => { boot(engineId.value) })
onBeforeUnmount(() => renderer.value?.destroy?.())

async function render(geojson, meta = {}) {
  // 启动是异步的：点击「上图」早于 boot 完成是常态，等它，而不是报"未就绪"
  if (!renderer.value && bootPromise) await bootPromise
  if (!renderer.value) { engineError.value = '渲染器未就绪'; return null }
  const l = renderer.value.renderGeoJSON(geojson, meta)
  // Cesium 的 renderGeoJSON 是异步的，统一成"能拿到就返回"
  if (l && typeof l.then === 'function') {
    return l.then((r) => ({ ...r, engine: engineId.value }))
  }
  return { ...l, engine: engineId.value }
}
function clearAll() { renderer.value?.clear?.(); emit('remove-layer', '*') }
defineExpose({ render })
</script>

<template>
  <section class="mapwrap panel">
    <div class="mapbar">
      <h3>地图</h3>
      <select v-model="engineId" @change="boot(engineId)">
        <option v-for="e in engines" :key="e.id" :value="e.id">{{ e.name }}</option>
      </select>
      <span class="dim">{{ (layers || []).length }} 层</span>
      <button @click="clearAll">清空图层</button>
    </div>
    <div ref="box" class="mapbox" />
    <p v-if="engineError" class="errline">{{ engineError }}</p>
  </section>
</template>

<style scoped>
.mapwrap { display: flex; flex-direction: column; min-height: 0; overflow: hidden; }
.mapbar { display: flex; align-items: center; gap: 10px; padding: 9px 12px;
  border-bottom: 1px solid var(--line); }
.mapbar h3 { margin: 0; }
.mapbox { flex: 1; min-height: 320px; }
.errline { margin: 0; padding: 8px 12px; color: var(--rose); font-size: 12.5px;
  border-top: 1px solid var(--line); }
</style>
