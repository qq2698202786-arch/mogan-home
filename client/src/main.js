import { createApp } from 'vue'
import App from './App.vue'
import { registerRenderer } from './lib/renderers/index.js'
import { maplibreRenderer } from './lib/renderers/maplibre.js'
import { cesiumRenderer } from './lib/renderers/cesium.js'
import './style.css'

// 渲染器是插件：内置两个先注册，W4 嵌入平台后平台可继续注册自己的
registerRenderer(maplibreRenderer)
registerRenderer(cesiumRenderer)

createApp(App).mount('#app')
