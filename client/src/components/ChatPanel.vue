<script setup>
/** LLM 会话面板：OpenAI 兼容端点 + GeoMCP 工具集 + 执行类人在环。
 *  端点/密钥/模型存 localStorage（不内置任何模型；端点不可用时面板明示错误）。 */
import { computed, ref } from 'vue'
import { GeoMCPError } from '../lib/geomcp.js'
import { buildTools, needsConfirm, pendingCalls, runTool } from '../lib/agent.js'

const props = defineProps({ caps: Object, clientFactory: Function, activeUrl: String })

const LS_KEY = 'gnx.llm'
const saved = (() => {
  try { return JSON.parse(localStorage.getItem(LS_KEY) || '{}') } catch { return {} }
})()
const settings = ref({
  baseUrl: saved.baseUrl || 'http://127.0.0.1:8901/v1',
  key: saved.key || '',
  model: saved.model || 'geo-model'
})
function saveSettings() { localStorage.setItem(LS_KEY, JSON.stringify(settings.value)) }

const messages = ref([])
const input = ref('')
const busy = ref(false)
const error = ref('')
const showSettings = ref(false)
const MAX_ROUNDS = 4

const tools = computed(() => buildTools(props.caps))

function toApi() {
  return messages.value
    .filter((m) => ['user', 'assistant', 'tool'].includes(m.role))
    .map((m) => (m.role === 'assistant'
      ? { role: 'assistant', content: m.content || null, tool_calls: m.tool_calls || undefined }
      : { role: m.role, content: m.content, tool_call_id: m.tool_call_id }))
}

function askUser(callMsg) {
  return new Promise((resolve) => { callMsg.resolve = resolve })
}
function decide(callMsg, ok) {
  callMsg.status = ok ? 'approved' : 'denied'
  callMsg.resolve?.(ok)
}

async function loop(round) {
  if (round > MAX_ROUNDS) {
    messages.value.push({ role: 'assistant', content: `（已达 ${MAX_ROUNDS} 轮工具上限，停止循环）` })
    return
  }
  const res = await fetch(`${settings.value.baseUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(settings.value.key ? { authorization: `Bearer ${settings.value.key}` } : {})
    },
    body: JSON.stringify({ model: settings.value.model, messages: toApi(), tools: tools.value })
  })
  if (!res.ok) throw new Error(`LLM 端点 HTTP ${res.status}：${(await res.text()).slice(0, 200)}`)
  const m = (await res.json()).choices?.[0]?.message
  if (!m) throw new Error('LLM 响应缺少 choices[0].message')
  messages.value.push({ role: 'assistant', content: m.content || '', tool_calls: m.tool_calls })
  const calls = pendingCalls(m)
  if (!calls.length) return
  for (const c of calls) {
    const callMsg = { role: 'call', call: c, status: needsConfirm(c.name) ? 'pending' : 'auto' }
    messages.value.push(callMsg)
    if (callMsg.status === 'pending') {
      const ok = await askUser(callMsg)
      if (!ok) {
        messages.value.push({ role: 'tool', tool_call_id: c.id, content: '用户拒绝执行该调用' })
        continue
      }
      callMsg.status = 'approved'
    }
    try {
      const client = props.clientFactory(props.activeUrl)
      const out = await runTool(client, c.name, c.args)
      callMsg.result = out
      messages.value.push({ role: 'tool', tool_call_id: c.id,
        content: JSON.stringify(out).slice(0, 4000) })
    } catch (e) {
      callMsg.result = { error: e.message }
      messages.value.push({ role: 'tool', tool_call_id: c.id,
        content: `错误${e instanceof GeoMCPError ? ` ${e.code}` : ''}：${e.message}` })
    }
  }
  await loop(round + 1)
}

async function send() {
  const text = input.value.trim()
  if (!text || busy.value) return
  if (!props.activeUrl) { error.value = '先连接一个节点'; return }
  input.value = ''
  error.value = ''
  busy.value = true
  messages.value.push({ role: 'user', content: text })
  try {
    await loop(0)
  } catch (e) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <aside class="chat panel">
    <div class="head">
      <h3>会话 <span class="dim">（工具 = GeoMCP · 执行需确认）</span></h3>
      <button @click="showSettings = !showSettings">⚙</button>
    </div>
    <div v-if="showSettings" class="settings">
      <label>端点 <input v-model="settings.baseUrl" class="mono" placeholder="http://host:port/v1" /></label>
      <label>密钥 <input v-model="settings.key" type="password" class="mono" placeholder="可选" /></label>
      <label>模型 <input v-model="settings.model" class="mono" /></label>
      <button @click="saveSettings">保存</button>
      <p class="dim note">存 localStorage；不内置模型。执行类工具一律先展示后确认。</p>
    </div>
    <div class="msgs">
      <div v-for="(m, i) in messages" :key="i" :class="['msg', m.role]">
        <template v-if="m.role === 'call'">
          <div class="callcard">
            <strong class="mono">{{ m.call.name }}</strong>
            <em class="tag" :class="m.status === 'denied' ? 'err' : m.status === 'pending' ? '' : 'ok'">
              {{ m.status === 'pending' ? '待确认' : m.status === 'approved' ? '已确认'
                : m.status === 'denied' ? '已拒绝' : '只读·自动' }}
            </em>
            <pre>{{ JSON.stringify(m.call.args, null, 1) }}</pre>
            <div v-if="m.status === 'pending'" class="btns">
              <button class="primary" @click="decide(m, true)">确认执行</button>
              <button @click="decide(m, false)">拒绝</button>
            </div>
          </div>
        </template>
        <pre v-else-if="m.role === 'tool'" class="toolout">{{ m.content }}</pre>
        <p v-else>{{ m.content }}</p>
      </div>
      <p v-if="busy" class="dim thinking">思考中…</p>
    </div>
    <p v-if="error" class="errline">{{ error }}</p>
    <div class="composer">
      <input v-model="input" placeholder="问节点点什么…（Enter 发送）" @keyup.enter="send" />
      <button class="primary" :disabled="busy" @click="send">发送</button>
    </div>
  </aside>
</template>

<style scoped>
.chat { display: flex; flex-direction: column; width: 400px; max-width: 92vw; height: 100%;
  position: fixed; right: 12px; top: 70px; bottom: 12px; z-index: 40; }
.head { display: flex; align-items: center; padding: 9px 12px; border-bottom: 1px solid var(--line); }
.head h3 { margin: 0; font-size: 13px; color: var(--cyan); }
.head button { margin-left: auto; }
.settings { display: flex; flex-direction: column; gap: 6px; padding: 10px 12px;
  border-bottom: 1px solid var(--line); }
.settings label { display: flex; gap: 6px; align-items: center; font-size: 12px; color: var(--dim); }
.settings input { flex: 1; }
.msgs { flex: 1; overflow: auto; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
.msg.user p { background: rgba(87, 215, 255, .1); border: 1px solid rgba(87, 215, 255, .3);
  border-radius: 10px; padding: 6px 10px; margin: 0; align-self: flex-end; }
.msg.assistant p { margin: 0; }
.callcard { border: 1px solid var(--amber); border-radius: 10px; padding: 7px 9px;
  background: rgba(255, 198, 92, .06); display: flex; flex-direction: column; gap: 5px; }
.callcard pre, .toolout { margin: 0; font-size: 11.5px; white-space: pre-wrap; word-break: break-all;
  max-height: 180px; overflow: auto; }
.toolout { border: 1px solid var(--line); border-radius: 8px; padding: 6px 8px; color: var(--dim); }
.btns { display: flex; gap: 8px; }
.composer { display: flex; gap: 8px; padding: 9px 12px; border-top: 1px solid var(--line); }
.composer input { flex: 1; }
.errline { color: var(--rose); font-size: 12px; margin: 4px 12px; }
.note { font-size: 11.5px; margin: 2px 0 0; }
.thinking { font-size: 12px; }
</style>
