import App from './App'
import { createSSRApp } from 'vue'
import { createPinia } from 'pinia'
import { wotQueue } from './utils/wotQueue.js'

export function createApp() {
  const app = createSSRApp(App)
  const pinia = createPinia()
  app.use(pinia)
  /*
   * 给 wot-design-uni 注入安全的浮层队列。
   * 清空所有数据时首页多行 wd-swipe-action 同时卸载，
   * 库自带的模块级队列会访问已销毁代理的 `$` 并抛错。
   *
   * 只用全局 mixin，不再同时 app.provide：
   * 两处都写会让 App 自身出现重复 provide 并触发 Vue 警告。
   * mixin 会覆盖 App 和每个页面，页面里的 wot 组件都能取到同一个单例。
   */
  app.mixin({
    provide: {
      __QUEUE_KEY__: wotQueue
    }
  })
  return {
    app,
    pinia
  }
}
