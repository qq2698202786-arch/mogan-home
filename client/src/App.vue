<script setup>
import { reactive, ref } from 'vue'
import { GeoMCPClient, GeoMCPError } from './lib/geomcp.js'
import NodeBar from './components/NodeBar.vue'
import SkillPanel from './components/SkillPanel.vue'
import MapView from './components/MapView.vue'
import ResultPanel from './components/ResultPanel.vue'

const nodeUrl = ref('/node')
const node = reactive({ ok: false, busy: false, error: '', health: null, caps: null })
const client = ref(null)
const lastRun = ref(null)
const mapRef = ref(null)
const layers = ref([])

async function connect(url) {
  node.busy = true
  node.error = ''
  try {
    const c = new GeoMCPClient(url)
    const [health, caps] = await Promise.all([c.health(), c.capabilities()])
    client.value = c
    node.health = health
    node.caps = caps
    node.ok = true
  } catch (e) {
    node.ok = false
    node.health = null
    node.caps = null
    node.error = e instanceof GeoMCPError ? `${e.message}${e.hint ? ` —— ${e.hint}` : ''}` : e.message
  } finally {
    node.busy = false
  }
}

async function runSkill(req) {
  if (!client.value) return
  lastRun.value = { busy: true, requestId: req.requestId, baseUrl: nodeUrl.value }
  try {
    const out = await client.value.execute(req.skill, {
      params: req.params,
      geocards: req.geocards,
      spatial: req.spatial,
      contractBinding: req.contractBinding
    })
    lastRun.value = { busy: false, ok: true, skill: req.skill, result: out, baseUrl: nodeUrl.value }
  } catch (e) {
    lastRun.value = {
      busy: false, ok: false, skill: req.skill, baseUrl: nodeUrl.value,
      error: { code: e.code ?? null, message: e.message, hint: e.hint || '', data: e.data ?? null }
    }
  }
}

/** 结果面板发现 GeoJSON → 上图（渲染器插件画，App 不关心是 2D 还是 3D）。
 *  Cesium 渲染器是异步的，这里统一 await。 */
async function plot(payload) {
  let l = mapRef.value?.render(payload.geojson, payload)
  if (l && typeof l.then === 'function') l = await l
  if (l) layers.value = [...layers.value, l]
}

function onLayerRemoved(id) {
  layers.value = id === '*' ? [] : layers.value.filter((l) => l.layerId !== id)
}
</script>

<template>
  <div class="shell">
    <NodeBar v-model="nodeUrl" :node="node" @connect="connect" />
    <main class="grid">
      <SkillPanel class="col-left" :caps="node.caps" :disabled="!node.ok" @run="runSkill" />
      <MapView ref="mapRef" :layers="layers" @remove-layer="onLayerRemoved" />
      <ResultPanel class="col-right" :run="lastRun" @plot="plot" />
    </main>
  </div>
</template>

<style scoped>
.shell { display: flex; flex-direction: column; height: 100%; }
.grid { flex: 1; min-height: 0; display: grid; gap: 10px; padding: 10px;
  grid-template-columns: 320px minmax(0, 1fr) 340px; }
.col-left, .col-right { min-height: 0; overflow: auto; }
@media (max-width: 1100px) {
  .grid { grid-template-columns: 1fr; grid-template-rows: auto 420px auto; }
}
</style>
