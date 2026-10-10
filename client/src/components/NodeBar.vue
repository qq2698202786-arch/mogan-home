<script setup>
import { computed } from 'vue'

const props = defineProps({ modelValue: String, node: Object })
const emit = defineEmits(['connect', 'update:modelValue'])
const url = computed({
  get: () => props.modelValue,
  set: (v) => emit('update:modelValue', v)
})
const plugins = computed(() => props.node?.health?.plugins || [])
</script>

<template>
  <header class="bar panel">
    <div class="brand">
      <span class="dot" :class="{ on: node.ok }" />
      <strong>GeoNexus</strong><span class="dim">轻客户端</span>
    </div>
    <input v-model="url" class="url mono" spellcheck="false"
           placeholder="节点地址：/node（开发代理）或 http://192.168.100.101:8787"
           @keyup.enter="emit('connect', url)" />
    <button class="primary" :disabled="node.busy" @click="emit('connect', url)">
      {{ node.busy ? '连接中…' : '连接节点' }}
    </button>
    <div v-if="node.ok" class="facts">
      <span class="tag ok">{{ node.health.node }}</span>
      <span class="tag">协议 {{ node.health.protocol }} v{{ node.health.version }}</span>
      <span class="tag">{{ node.caps.skills?.length || 0 }} 技能</span>
      <span class="tag">{{ node.caps.geocards?.length || 0 }} 卡</span>
      <span v-for="p in plugins" :key="p.name" class="tag" :class="p.ok ? 'ok' : 'err'"
            :title="p.error || ''">插件 {{ p.name }}{{ p.version ? ` ${p.version}` : '' }} {{ p.ok ? '✓' : '✗' }}</span>
      <span v-if="node.caps.v2?.contract_binding" class="tag">V2 合约绑定 ✓</span>
    </div>
    <div v-else-if="node.error" class="facts"><span class="tag err">{{ node.error }}</span></div>
  </header>
</template>

<style scoped>
.bar { display: flex; align-items: center; gap: 10px; padding: 10px 14px; margin: 10px 10px 0;
  border-radius: 12px; flex-wrap: wrap; }
.brand { display: flex; align-items: center; gap: 7px; }
.dot { width: 9px; height: 9px; border-radius: 50%; background: #33475C; }
.dot.on { background: var(--teal); box-shadow: 0 0 8px rgba(60, 230, 176, .7); }
.url { flex: 1; min-width: 260px; }
.facts { display: flex; gap: 6px; flex-wrap: wrap; width: 100%; }
</style>
