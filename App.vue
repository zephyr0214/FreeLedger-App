<script>
import { useSettingStore } from '@/stores/setting.js'
import { openDb } from '@/api/db/index.js'
import { seedDefaultCategories, syncDefaultCategories } from '@/api/category.js'
import { writeAllTodaySnapshots, recalcAllBalances } from '@/api/account.js'
import { pruneOldRates } from '@/api/rateStore.js'
import { getAllSettings, setSettings } from '@/api/settings.js'
import { autoBackup } from '@/api/backup.js'
import { toDayKey } from '@/utils/date.js'
import { enableNativeFollowSystem } from '@/utils/theme.js'
import { confirmDialog } from '@/utils/dialog.js'
import { catchUpCycles } from '@/api/cycle.js'
import { showDbDiagnostics } from '@/api/db/diagnose.js'
import { useUpdateStore } from '@/stores/update.js'
import { consumePendingInstall, resumePendingDownload, setUpdateAppVisible } from '@/api/update.js'
import { warmCategoryIconCache } from '@/api/iconCache.js'
import { useAccountStore } from '@/stores/account.js'
import { useTransactionStore } from '@/stores/transaction.js'
import { clearSettingsCache } from '@/api/settings.js'
import { handleExternalOpen, installIncomingListener } from '@/api/shareIntent.js'

export default {
  data() {
    return {
      themeListener: null,
      /** 取消 newintent 监听的函数（onHide 不用，App 生命周期比页面长） */
      offIncoming: null
    }
  },
  async onLaunch() {
    console.log('[app] launch')

    // 1) 打开数据库并执行迁移
    try {
      await openDb()
    } catch (e) {
      console.error('[app] 数据库打开失败:', e.message)
      /**
       * ★ App.vue 在 App 端没有 template（不渲染任何东西）★
       *   所以这里没法挂 <AppDialog />，
       *   confirmDialog() 会走 utils/dialog.js 里的兜底路径（退回原生弹窗）。
       *   启动期还没有任何页面，弹窗只能靠原生。
       */
      const runDiagnose = await confirmDialog({
        title: '创建数据库失败',
        content: e.message,
        confirmText: '运行自检',
        cancelText: '忽略'
      })
      if (runDiagnose) {
        showDbDiagnostics()
      }
      return
    }

    // 2) 开启原生 UI 跟随系统深浅色
    //    ★ 必须在 settingStore.load() 之前 ★
    //      setUIStyle('auto') 让原生层先进入「跟随系统」状态；
    //      紧接着 store.load() → applyTheme() → applyNativeTheme()
    //      会按用户实际选的模式（浅/深/跟随）再设一次，
    //      这次设的值才是最终生效的值。
    //    顺序反过来的话，load() 里设好的样式会被这里的 'auto' 覆盖掉，
    //    表现就是「选了浅色，但原生层还按系统走」。
    //
    //    另外 setUIStyle('auto') 是监听主题切换事件的前提
    //    （官方文档：「在 App 上需要先调用 plus.nativeUI.setUIStyle('auto')
    //    开启跟随系统主题切换的功能，才能监听到主题切换事件」）。
    try {
      enableNativeFollowSystem()
    } catch (e) {
      console.warn('[app] setUIStyle 失败:', e.message)
    }

    // 3) 加载设置
    const settingStore = useSettingStore()
    try {
      await settingStore.load()
    } catch (e) {
      console.error('[app] 设置加载失败:', e.message)
    }

    // 3) 首次启动：写入默认分类
    try {
      const n = await seedDefaultCategories()
      if (n > 0) console.log(`[app] 已初始化 ${n} 个默认分类`)
    } catch (e) {
      console.error('[app] 默认分类初始化失败:', e.message)
    }

    /*
     * 3b) 对齐「系统分类」组（幂等，只补不改）
     *
     * ★ 它跟 seedDefaultCategories 不是一回事 ★
     *   默认分类表（那 9 组支出 + 9 组收入）只服务三种场景：
     *   全新安装、清空数据、导入覆盖 —— 全都走上面的 seedDefaultCategories()。
     *   这里只负责维护「系统分类」这一个固定的组：
     *     1. 老库里的「系统预置分类」改名成「系统分类」；
     *     2. 补齐它下面的固定子类（借出/借款归还/对账支出、
     *        借入/借款收回/对账收入/报销收入）。
     *   **它一条默认分类都不会插** —— 用户自己把分类删光了也不会被塞回来，
     *   这一点是刻意的：分类是用户的，只有能删得掉才算真的属于他。
     *
     * ★ 为什么不在迁移里做 ★
     *   迁移是先判断 user_version 再跑的，只跑一次；
     *   而「系统分类」这个组以后还会继续加固定子类（报销收入就是新加的），
     *   每次都加一条迁移的话，版本号会被这些纯数据变更顶得飞快。
     *   做成「每次启动对一遍」最省事，而且天然幂等。
     *
     * ★ 为什么必须 try 住 ★
     *   它只是「锦上添花」，失败绝不能让 App 起不来。
     */
    try {
      const r = await syncDefaultCategories()
      if (r.parents || r.children || r.renamed) {
        console.log(
          `[app] 系统分类已对齐（新增组 ${r.parents}、固定子类 ${r.children}、改名 ${r.renamed}）`
        )
      }
    } catch (e) {
      console.error('[app] 系统分类对齐失败:', e.message)
    }

    /*
     * 3c) 一次性修正「结算差额流水曾经重复扣余额」的历史数据
     *
     * ★ 这不是「重算所有账户余额」工具 ★
     *   设置页的维护入口和 Pinia 的 repair action 已经删除；
     *   这里保留的是一次性历史修正（只跑一次、成功后置标记），
     *   否则从 v19 之前升级上来的老库会一直带着重复扣减的余额。
     *
     * 失败不置标记，下次启动重试；修不完比不修更糟。
     */
    try {
      const settings = await getAllSettings()
      if (!settings.settlementBalanceFixed) {
        const n = await recalcAllBalances()
        await setSettings({ settlementBalanceFixed: true })
        console.log(`[app] 已修正结算差额余额（重算 ${n} 个账户）`)
      }
    } catch (e) {
      console.warn('[app] 结算差额余额修正失败:', e.message)
    }

    // 4) 每日快照（资产趋势的数据源）
    try {
      await writeAllTodaySnapshots()
    } catch (e) {
      console.warn('[app] 快照写入失败:', e.message)
    }

    // 5) 自动备份（每天首次启动）
    try {
      const settings = await getAllSettings()
      const today = toDayKey()
      if (settings.autoBackup && settings.lastBackupDay !== today) {
        const res = await autoBackup('daily')
        if (res) await setSettings({ lastBackupDay: today })
      }
    } catch (e) {
      console.warn('[app] 自动备份失败:', e.message)
    }

    /*
     * 5b) 清理过期汇率（每天首次启动）
     *
     * ★ 为什么放这里而不是 openDb 里 ★
     *   清理是纯维护任务，不能拖慢启动关键路径
     *   （openDb 里有迁移要跑）。挂在「一天一次」这批任务里最合适，
     *   和自动备份同一时机。
     *
     * ★ 只保留最近 30 天 ★
     *   汇率表是按天 × 币种存的（每天 16 行），
     *   而打开记账面板就会落一份当日快照 ——
     *   不清的话一年 5,840 行、十年 5.8 万行。
     *   数据量本身不致命，但它是纯缓存，留着没价值。
     *
     * ★ 清理不影响已有账目 ★
     *   每笔交易的汇率快照存在 txn.exchange_rate 里，永久保存。
     *   这里删的只是「历史查询缓存」。
     *
     * ★ 用 lastRatePruneDay 做每日闸门 ★
     *   不加的话每次冷启动都会跑一次 DELETE 查询，
     *   虽然很快但没必要。
     */
    try {
      const settings = await getAllSettings()
      const today = toDayKey()
      if (settings.lastRatePruneDay !== today) {
        await pruneOldRates(today)
        await setSettings({ lastRatePruneDay: today })
      }
    } catch (e) {
      console.warn('[app] 清理汇率失败:', e.message)
    }

    // 6) 监听系统主题变化
    //    setUIStyle('auto') 已在前面调过（它同时是收到事件的前提）
    this.bindThemeListener()

    /*
     * 6b) 外部打开：微信 / 文件管理器「用其他应用打开」把 JSON 交给本应用
     *
     * ★ 为什么放在启动流程最后 ★
     *   导入会清库重写（覆盖模式），必须等 openDb 的迁移、默认分类、
     *   每日备份这些前置动作全部完成，否则会和它们抢事务。
     *
     * ★ 冷启动 + 热启动两条路都要接 ★
     *   · 冷启动：应用被文件拉起 → onLaunch 里读一次启动 Intent；
     *   · 热启动：应用在后台时被拉起 → 系统不会重跑 onLaunch，
     *     走 Activity 的 onNewIntent，DCloud 暴露成 plus.globalEvent 的
     *     'newintent' 事件。该事件在个别机型/时机不触发，
     *     所以 onShow 里还会再兜一次（见下面的 onShow），
     *     重复的靠 api/shareIntent.js 里的 uri 去重挡住。
     */
    // #ifdef APP-PLUS
    this.bindIncomingListener()
    this.consumeIncomingFile()
    this.consumeInstallIntent()
    /*
     * 恢复「进程被杀前没下完 / 没装完」的系统下载任务
     *   DownloadManager 在系统进程里继续下载，但 JS 侧的 Promise 已经没了；
     *   冷启动时查一次：还在下载就接着轮询，下完了直接拉起安装器。
     */
    setTimeout(() => {
      resumePendingDownload().catch((e) => {
        console.warn('[app] 恢复更新下载失败:', e && e.message)
      })
    }, 1200)
    // #endif

    // 7) 检查更新（静默）：每次开屏查一次 Gitee 最新发行版。
    //    有新版本时，更新弹窗会在首页出现（UpdateDialog 挂在首页/我的/更新日志）；
    //    无新版、网络失败一律静默，绝不在开屏时打扰用户。
    //    延迟几秒再查：启动阶段数据库迁移、周期补记在排队，
    //    别让一个更新检查挤占首屏资源。
    // #ifdef APP-PLUS
    setTimeout(() => {
      useUpdateStore().checkForUpdate(true)
    }, 3000)

    /*
     * 图标缓存预热：只下「所有分类正在用的图标 + 主题页预览」，
     * 四种样式一起缓存；放到开屏关键路径之后，避免抢首屏网络。
     */
    setTimeout(() => {
      warmCategoryIconCache().catch((e) => {
        console.warn('[app] 预热图标缓存失败:', e && e.message)
      })
    }, 5000)
    // #endif
  },

  onShow() {
    setUpdateAppVisible(true)
    // 兜底：部分 Android 机型 uni.onThemeChange 不触发，每次回前台重读一次
    try {
      const settingStore = useSettingStore()
      if (settingStore.loaded) {
        settingStore.syncSystemTheme()
        // 回前台时也刷一次 tabBar：
        // 系统主题可能在后台变了，而事件没送达
        settingStore.refreshTabBar()
      }
    } catch (e) {}

    /*
     * 外部打开兜底（第 2 条通道）
     *
     * ★ 为什么 onShow 也要读一次 ★
     *   应用在后台时被「用其他应用打开」拉起，理论上走 newintent 事件，
     *   但该事件在部分机型/系统版本上不触发（社区反复提到）。
     *   onShow 一定会执行，所以在这里再读一次 Intent。
     *
     * ★ 不会重复导入 ★
     *   冷启动时 onLaunch 先读了同一个 uri，
     *   api/shareIntent.js 里有 8 秒同 uri 去重窗口，第二次直接返回 duplicate。
     *   延时 120ms 是为了等系统把 content:// 的临时读权限交过来。
     */
    // #ifdef APP-PLUS
    this.consumeIncomingFile(120)
    /*
     * ★ 点通知栏回来要拉安装器（bug 修复）★
     *   用户反馈：「下载完成后，点击通知栏为什么不能跳转到安装页面呢」。
     *   原因是通知没挂点击意图；现在挂了，但意图只能把 App 拉回前台，
     *   安装这一步得在 App 这边做 —— 所以 onShow 里必须读一次 Intent。
     *
     *   延时 300ms：先让 onShow 里其它初始化（主题、tabBar、待办）跑完，
     *   再拉安装界面 —— 否则安装界面一开，后面那些刷新全是白做。
     */
    setTimeout(() => { this.consumeInstallIntent() }, 300)
    // #endif

    // 周期自动补记：每次进前台都跑一次。
    // 游标（last_caught_up_day）保证幂等——同一天重复进不会重复记、
    // 用户手删的账也不会被重建。冷启动后首次 onShow 与这里一并覆盖。
    this.runCycleCatchUp()
  },

  onHide() {
    setUpdateAppVisible(false)
    console.log('[app] hide')
  },

  methods: {
    async runCycleCatchUp() {
      if (this._cycleCatchUpRunning) return
      this._cycleCatchUpRunning = true
      try {
        const added = await catchUpCycles()
        const total = added.reduce((s, r) => s + r.added, 0)
        if (total > 0) {
          console.log(`[app] 周期自动补记：${total} 笔（${added.length} 个周期）`)
          // 轻提示，不打断（用户在记账页/详情页会看到新流水）
          try { uni.showToast({ title: `已自动补记 ${total} 笔周期账`, icon: 'none' }) } catch (e) {}

          /*
           * ★ 补记完必须通知页面重新拉数据（用户反馈的 bug）★
           *   竞态：App.vue 的 onShow 和页面自己的 onShow 是两条独立的异步流。
           *   页面 onShow 里的 loadAll(true) 不会等补记写完库 ——
           *   它先查出旧数据、渲染完，补记才落库，
           *   于是「首页补齐周期记账之后不能立刻显示出来」，
           *   得等下一次刷新（切 tab / 再次回前台）才看得到。
           *
           *   这里补记成功、且确实新增了流水时发一个全局事件，
           *   各页面监听后主动 reload，把新流水立刻刷出来。
           *   ★ 只在 total > 0 时发 ★
           *     没有新增流水就不发，避免每次进前台都让所有页面白白重查一遍。
           */
          try { uni.$emit('cycle:caughtup', total) } catch (e) {}
        }
      } catch (e) {
        console.warn('[app] 周期补记失败:', e && e.message)
      } finally {
        this._cycleCatchUpRunning = false
      }
    },

    bindThemeListener() {
      // ★ 订阅交给 store 统一管理 ★
      //   之前这里自己监听 uni.onThemeChange，
      //   但回调里只比较 settingStore.systemDark，
      //   而 App 端 onThemeChange 在部分 Android 机型上不触发，
      //   加上读到的 theme 字段本身在 Android 上就常返回 light，
      //   结果系统切深色 App 完全没反应。
      //
      //   现在 store.watchSystemTheme() 走双保险通道
      //   （uni.onThemeChange + plus.globalEvent），
      //   并且用 osTheme 复核，onShow 再兜底重读一次。
      try {
        const settingStore = useSettingStore()
        settingStore.watchSystemTheme()
      } catch (e) {
        console.warn('[app] 主题监听失败，将依赖 onShow 兜底:', e.message)
      }
    },

    /* ------------------------------------------------ 外部打开导入 */

    /**
     * 注册「应用在后台时被文件唤醒」的监听（newintent）。
     *
     * 回调**没有参数**（官方事件原型 onTrig()），
     * 里面要自己再去读 Intent —— 这部分封装在
     * api/shareIntent.js 的 installIncomingListener 里。
     */
    bindIncomingListener() {
      if (this.offIncoming) return
      /*
       * ★ 同一个 newintent 事件还要管「点通知栏」（bug 修复）★
       *   shareIntent 那边只关心「有没有文件要导入」，
       *   而点通知栏回来时 Intent 里带的是安装包路径 ——
       *   两件事都靠同一个入口，所以在这里并行挂一个监听。
       *
       *   不能合并到 installIncomingListener 里：
       *   那个函数在 api/shareIntent.js，职责是「文件导入」，
       *   把安装逻辑塞进去会让两个不相干的功能缠在一起。
       */
      try {
        plus.globalEvent.addEventListener('newintent', this.onNewIntentForInstall)
      } catch (e) {
        console.warn('[app] newintent 监听（安装引导）失败:', e && e.message)
      }
      try {
        this.offIncoming = installIncomingListener({
          silent: true,
          /*
           * ★ 这里要自己刷新 + 自己提示 ★
           *   newintent 是从原生层直接进来的，不经过 consumeIncomingFile()，
           *   所以「导入后重载数据」和「告诉用户导了多少」都得在这里做，
           *   否则用户看到的是：弹了一下 → 页面还是旧数据。
           */
          onImported: async (report) => {
            await this.refreshAfterImport()
            this.reportImported(report)
          }
        })
      } catch (e) {
        console.warn('[app] newintent 监听失败，将依赖 onShow 兜底:', e && e.message)
      }
    },

    /**
     * newintent 回调（安装引导专用）
     *
     * ★ 为什么要在这里再调一次 ★
     *   App 在后台时点通知栏，系统走 Activity.onNewIntent，
     *   不会重跑 onLaunch。onShow 也会跑，但部分机型上 onShow
     *   拿到的 Intent 可能还是旧的（newintent 反而更早）。
     *   两条都挂，去重在 api/update.js 里，不会重复弹安装界面。
     *
     * 延时 300ms 同 onShow 那边：先让页面恢复再拉系统界面。
     */
    onNewIntentForInstall() {
      setTimeout(() => { this.consumeInstallIntent() }, 300)
    },

    /**
     * 读一次启动 Intent：如果是「点通知栏回来」，拉起安装器。
     *
     * ★ 为什么放在 App.vue 而不在 store 里 ★
     *   它不是一次「用户点了什么」的动作，而是**启动时的环境检查** ——
     *   和上面的外部打开导入同类（都是「读 Intent，然后做一件事」）。
     *   放 store 里会变成一个没人调的 action，反而更难找。
     *
     * ★ 三个时机都会调 ★
     *   onLaunch（冷启动）、onShow（从后台回来）、
     *   以及 api/shareIntent.js 的 newintent 回调（部分机型只走这条）。
     *   api/update.js 里有「同一路径只处理一次」的去重，
     *   所以调多了不会连弹两次安装界面。
     */
    async consumeInstallIntent() {
      try {
        const res = await consumePendingInstall()
        if (res && res.handled) console.log('[app] 已从通知栏引导安装:', res.path)
      } catch (e) {
        console.warn('[app] 读取安装引导失败:', e && e.message)
      }
    },

    /**
     * 读一次当前 Intent，若带着文件就导入。
     *
     * @param {number} delay 延迟毫秒。冷启动用 0；onShow 用 120，
     *                       给系统把 content:// 的临时读权限交过来留点时间。
     */
    consumeIncomingFile(delay = 0) {
      const run = async () => {
        try {
          /*
           * ★ 这里不要用 onImported 做刷新 ★
           *   onImported 是导入流程内部的回调，它是**不 await** 的
           *   （见 api/shareIntent.js），如果在那里刷新，
           *   下面 reportImported 的 reLaunch 可能抢在刷新完成之前，
           *   页面重建时读到的仍是旧 store。
           *   所以放在 handleExternalOpen 返回之后，串行做。
           */
          const res = await handleExternalOpen({ silent: true })
          if (!res || !res.handled) return
          await this.refreshAfterImport()
          this.reportImported(res.report)
        } catch (e) {
          console.warn('[app] 外部打开处理失败:', e && e.message)
        }
      }
      if (delay > 0) setTimeout(run, delay)
      else run()
    },

    /**
     * 导入后刷新全局数据。
     *
     * 顺序照抄 pages/settings/data.vue 的导入流程：
     * 清 settings 缓存 → 重载设置 → 账户 → 首页交易。
     * 少任何一步都会出现「数据导进来了但界面还是旧的」。
     */
    async refreshAfterImport() {
      try {
        clearSettingsCache()
        await useSettingStore().load()
      } catch (e) {
        console.warn('[app] 导入后重载设置失败:', e && e.message)
      }
      try {
        await useAccountStore().refresh()
      } catch (e) {
        console.warn('[app] 导入后刷新账户失败:', e && e.message)
      }
      try {
        await useTransactionStore().loadHome(true)
      } catch (e) {
        console.warn('[app] 导入后刷新流水失败:', e && e.message)
      }
      // 通知各页面自己再拉一次（统计页的月视图、账户页的图表等）
      try { uni.$emit('data:imported') } catch (e) {}
    },

    /**
     * 导入成功的提示与跳转。
     *
     * ★ 为什么要跳首页 ★
     *   导入是覆盖，用户原来停在「统计 / 账户详情」这类页面上，
     *   数据已经整库换掉了，继续留在那页看到的很可能是空数据 / 错位数据。
     *   切回首页最稳。
     */
    reportImported(report) {
      const r = report || {}
      const text = `已导入 ${r.accounts || 0} 账户 / ${r.transactions || 0} 笔`
      try {
        uni.showToast({ title: text, icon: 'none', duration: 2500 })
      } catch (e) {}

      try {
        const pages = getCurrentPages()
        const top = pages[pages.length - 1]
        const route = top && top.route ? String(top.route) : ''
        // 已经在首页就不跳，避免无谓的闪一下
        if (route !== 'pages/index/index') {
          uni.reLaunch({ url: '/pages/index/index' })
        }
      } catch (e) {}
    }
  }
}
</script>

<style>
/* ============================================================
   全局样式 —— 所有颜色走 CSS 变量，由各页面根节点注入
   ============================================================ */

page {
  background-color: var(--app-bg, #f7f8fa);
  color: var(--app-text, #323233);
  font-family: -apple-system, BlinkMacSystemFont, 'Helvetica Neue', Helvetica,
    'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif;
  font-size: 28rpx;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
  /**
   * 页面高度撑满可用区域。
   *
   * 软键盘「整页上移」的根治办法是两个配置叠加：
   *   1. pages.json → globalStyle.app-plus.softinputMode = "adjustResize"
   *      （uni-app 默认是 adjustPan，会把整个 webview 上推）
   *   2. 输入框 adjust-position="false"
   *      禁止框架把页面滚动到输入框可见
   *
   * 这两项关掉后，页面本身不会动；只有 QuickAddBar 这个 position:fixed
   * 的输入条根据键盘高度主动上移，视觉上就是「输入条浮起来，页面不动」。
   */
  height: 100%;
}

/*
 * 首帧背景兜底
 *
 * ★ 为什么 page 上面已经写了还要补 ★
 *   --app-bg 注入在 .app-page 根节点上，page/html/body 本身拿不到
 *   CSS 变量，只能吃 #f7f8fa 兜底。深色主题下切 tab 时，
 *   新 webview 第一帧会先露出浅色底，再被 .app-page 盖住 —— 就是闪白。
 *   这里按系统深浅色先铺一层正确底色；手动深色由 AppTabBar 在
 *   setup 里调 uni.setBackgroundColor / webview.setStyle 再兜一次。
 */
html,
body,
#app,
uni-page-body,
uni-page-wrapper {
  background-color: #F7F8FA;
}

@media (prefers-color-scheme: dark) {
  page,
  html,
  body,
  #app,
  uni-page-body,
  uni-page-wrapper {
    background-color: #000000;
  }
}

view, text, scroll-view, image {
  box-sizing: border-box;
}

/* 通用卡片 */
.app-card {
  background-color: var(--app-card, #ffffff);
  border-radius: 20rpx;
  padding: 32rpx;
  box-shadow: var(--app-shadow, 0 2rpx 16rpx rgba(0, 0, 0, 0.06));
}

/**
 * ============================================================
   全 App 统一的卡片材质
   ============================================================
 *
 * ★ 为什么用 body .app-page 前缀 ★
 *   各页面自己的 .card / .form-card 是 scoped 样式（带 [data-v]），
 *   全局只写 .card 会和它们同权重，谁后加载谁赢，结果不可控。
 *   body .app-page .card 多一个元素权重，能稳定压过页面的旧圆角/阴影，
 *   同时执行「页面想保留的内边距和布局不动」——这里只统一外观。
 *
 * ★ 为什么把类名列成一长串 ★
 *   项目历史遗留了多种卡片命名（form-card / tag-list / cat-group…），
 *   现在不逐个改模板，先用一份全局材质把它们拉到同一套视觉。
 *   新页面直接用 .card 或 .form-card 即可。
 */
body .app-page .card,
body .app-page .form-card,
body .app-page .tag-list,
body .app-page .cat-group,
body .app-page .person-group,
body .app-page .day-list,
body .app-page .rate-item,
body .app-page .empty-wrap,
body .app-page .menu-list,
body .app-page .acc-list,
body .app-page .day-card,
body .app-page .batch-card,
body .app-page .detail-card,
body .app-page .month-card,
body .app-page .state-box,
body .app-page .group > .group-list,
body .app-page .txn-setting-card,
body .app-page .preset-grid,
body .app-page .prose-card,
body .app-page .rel-card,
body .app-page .stat-cell,
body .app-page .heat-card {
  background-color: var(--app-card, #ffffff);
  border: 1rpx solid var(--app-line, #ebedf0);
  border-radius: 24rpx;
  box-shadow:
    0 18rpx 44rpx -36rpx rgba(15, 23, 42, 0.35),
    inset 0 1rpx 0 var(--app-line, #ebedf0);
}

/**
 * 详情页 / 分类页顶部的汇总卡：
 * 和首页概览卡同一套「主视觉」——渐变、描边、深投影、右上角光斑。
 */
body .app-page .summary-card {
  position: relative;
  overflow: hidden;
  background:
    radial-gradient(95% 70% at 100% 0%, var(--app-primary-light, rgba(25, 137, 250, 0.14)) 0%, transparent 58%),
    linear-gradient(145deg, var(--app-hero-from, #f3f7ff) 0%, var(--app-card, #ffffff) 58%, var(--app-card, #ffffff) 100%);
  border: 1rpx solid var(--app-line, #ebedf0);
  border-radius: 32rpx;
  box-shadow:
    0 26rpx 64rpx -38rpx rgba(15, 23, 42, 0.38),
    0 2rpx 8rpx rgba(15, 23, 42, 0.04),
    inset 0 1rpx 0 var(--app-line, #ebedf0);
}

body .app-page .summary-card::before {
  content: '';
  position: absolute;
  width: 300rpx;
  height: 300rpx;
  top: -160rpx;
  right: -90rpx;
  border-radius: 50%;
  background: radial-gradient(circle, var(--app-primary-light, rgba(25, 137, 250, 0.14)) 0%, transparent 70%);
  pointer-events: none;
}

/* 深色：卡片从纯黑底里抬起来，材质与四个主页面完全一致 */
body .app-page.wot-theme-dark .card,
body .app-page.wot-theme-dark .form-card,
body .app-page.wot-theme-dark .tag-list,
body .app-page.wot-theme-dark .cat-group,
body .app-page.wot-theme-dark .person-group,
body .app-page.wot-theme-dark .day-list,
body .app-page.wot-theme-dark .rate-item,
body .app-page.wot-theme-dark .empty-wrap,
body .app-page.wot-theme-dark .menu-list,
body .app-page.wot-theme-dark .acc-list,
body .app-page.wot-theme-dark .day-card,
body .app-page.wot-theme-dark .batch-card,
body .app-page.wot-theme-dark .detail-card,
body .app-page.wot-theme-dark .month-card,
body .app-page.wot-theme-dark .state-box,
body .app-page.wot-theme-dark .group > .group-list,
body .app-page.wot-theme-dark .txn-setting-card,
body .app-page.wot-theme-dark .preset-grid,
body .app-page.wot-theme-dark .prose-card,
body .app-page.wot-theme-dark .rel-card,
body .app-page.wot-theme-dark .stat-cell,
body .app-page.wot-theme-dark .heat-card {
  background-color: var(--app-card, #1c1c1e);
  border-color: rgba(255, 255, 255, 0.07);
  box-shadow:
    0 18rpx 44rpx -36rpx rgba(0, 0, 0, 0.85),
    inset 0 1rpx 0 rgba(255, 255, 255, 0.05);
}

body .app-page.wot-theme-dark .summary-card {
  background:
    radial-gradient(95% 70% at 100% 0%, var(--app-primary-light, rgba(25, 137, 250, 0.2)) 0%, transparent 58%),
    linear-gradient(145deg, var(--app-card-2, #2c2c2e) 0%, var(--app-card, #1c1c1e) 58%, var(--app-bg, #000000) 100%);
  border-color: rgba(255, 255, 255, 0.08);
  box-shadow:
    0 30rpx 70rpx -40rpx rgba(0, 0, 0, 0.9),
    0 2rpx 8rpx rgba(0, 0, 0, 0.35),
    inset 0 1rpx 0 rgba(255, 255, 255, 0.07);
}

/**
 * 设置类页面的分区标题：统一成「主题色竖条 + 加粗小标题」。
 * 只匹配 .section 的直接子节点，不会误伤首页 .section-head 里的标题。
 */
body .app-page .section > .section-title {
  font-size: 26rpx;
  font-weight: 700;
  color: var(--app-text-2, #646566);
  line-height: 1.2;
  letter-spacing: 0.3rpx;
  border-left: 6rpx solid var(--app-primary, #1989fa);
  padding-left: 14rpx;
}

/* 详情页 / 设置页的顶部导航：背景交给 .app-page 的环境光 */
body .app-page .nav-bar {
  background-color: transparent;
}

body .app-page .nav-title {
  font-size: 32rpx;
  font-weight: 700;
  letter-spacing: 0.2rpx;
  color: var(--app-text, #323233);
}

/**
 * 底部弹层统一顶部圆角 / 描边 / 投影。
 * wot 的 popup 本身只管定位，各业务 sheet 自己写 custom-style；
 * 这里补一条全局兜底，新增弹层不写也不至于出现直角。
 */
.wd-popup.wd-popup--bottom {
  border-radius: 28rpx 28rpx 0 0;
  border-top: 1rpx solid var(--app-line, rgba(0, 0, 0, 0.08));
  box-shadow: 0 -12rpx 40rpx rgba(0, 0, 0, 0.16);
}

.wot-theme-dark .wd-popup.wd-popup--bottom {
  border-top-color: rgba(255, 255, 255, 0.08);
  box-shadow: 0 -12rpx 40rpx rgba(0, 0, 0, 0.55);
}

.wd-popup.wd-popup--center {
  border-radius: 28rpx;
}

/**
 * 通用页面容器
 *
 * ★ 高度必须用 flex 而不是 min-height:100vh ★
 *   之前用 min-height + padding-bottom，会出现两个问题：
 *     1. tabBar 页面的 100vh 已经包含了 tabBar 区域，再叠 padding 就多出空白
 *     2. scroll-view 没有父级 flex 约束，高度只能靠 JS 猜，必然算不准
 *
 *   现在：.app-page 撑满 page，纵向 flex；scroll-view 用 flex:1 吃满剩余空间。
 *   高度完全由渲染引擎计算，顶部状态栏、底部 tabBar、安全区都不用我们管。
 */
.app-page {
  display: flex;
  flex-direction: column;
  height: 100%;
  /* 注意：这里不要加 transform / filter / perspective，
     它们会让 position:fixed 的子元素（如悬浮按钮）改为相对本容器定位 */
  position: relative;
  background-color: var(--app-bg, #f7f8fa);
  /*
   * 全 App 统一的顶部环境光。
   *
   * ★ 为什么画在根节点背景上，而不是每个页面塞一个绝对定位 view ★
   *   背景图天然在所有页面内容下面，不需要给 page-scroll / header
   *   加 z-index（加错层级会把日期下拉、日历弹层压到内容下面）。
   *   29 个页面共用这一条，任何新页面自动获得同一套光晕。
   */
  background-image: radial-gradient(
    90% 42% at 14% 0%,
    var(--app-primary-light, rgba(25, 137, 250, 0.14)) 0%,
    transparent 72%
  );
  background-repeat: no-repeat;
  background-position: top center;
  background-size: 100% 420rpx;
  /* 纵向裁剪交给 scroll-view，本层不裁剪，避免 fixed 悬浮按钮被切 */
  overflow: visible;
}

/* 页面内的滚动区：自动占满 header / 导航之外的剩余高度 */
.app-page > .page-scroll,
.app-page > .list-scroll {
  flex: 1;
  height: 0;         /* 关键：让 flex:1 生效，否则内容会把容器撑高 */
  overflow: hidden;
}

/* 非滚动内容区（如引导页、全屏弹层） */
.app-page > .flex-fill {
  flex: 1;
  min-height: 0;
}

/**
 * 滚动内容末尾的留白。
 * 放在全局是因为 16 个页面都要用，且必须叠加安全区，
 * 否则最后一条内容会被 tabBar 或底部手势条压住。
 *
 * ★ 这个值只够「原生 tabBar 或手势条」★
 *   tab 页现在用的是悬浮圆角底栏（浮在内容之上，不占布局），
 *   需要更多留白，见下面的 .tabbar-space。
 */
.bottom-space {
  height: calc(env(safe-area-inset-bottom) + 40rpx);
}

/**
 * tab 页专用底部留白：给悬浮底栏让位。
 *
 * ★ 为什么需要单独一个类 ★
 *   原生 tabBar 会「占掉」页面底部高度，内容自然不会被挡；
 *   换成自绘悬浮栏后它浮在内容之上，不占布局 ——
 *   若还用 40rpx 的 .bottom-space，最后一条记录会被底栏压住。
 *
 * 数值来源：
 *   底栏高度 128rpx + 底边距 16rpx + 安全区，再留 24rpx 呼吸空间
 *   → 168rpx + 安全区。留多了页面底部会空一大截，留少了会压住内容。
 */
.tabbar-space {
  height: calc(env(safe-area-inset-bottom) + 168rpx);
}

/* 文本工具类 */
.t-title {
  font-size: 32rpx;
  font-weight: 600;
  color: var(--app-text, #323233);
}
.t-secondary {
  font-size: 26rpx;
  color: var(--app-text-2, #646566);
}
.t-tertiary {
  font-size: 24rpx;
  color: var(--app-text-3, #969799);
}

/* 分割线 */
.app-divider {
  height: 1rpx;
  background-color: var(--app-line, #ebedf0);
}

/* 单行省略 */
.ellipsis {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

/**
 * ============================================================
   分段切换控件（segmented control）
   ============================================================

   ★ 为什么收敛到全局 ★
     同一个「二选一」控件原本有三份独立实现，而且都是
     「浅灰底槽 + 白底选中块」：
       · components/DateFilterBar.vue  年月日筛选 / 自定义筛选
       · pages/stats/index.vue         支出收入、一级二级等 6 组
       · pages/settings/category.vue   支出分类 / 收入分类
     浅色模式下底槽 --app-card-2(#F7F8FA) 与选中块 --app-card(#FFFFFF)
     亮度只差不到 2%，控件看起来就是一行字 ——
     用户反馈的「不像一个可切换的按钮」就是这个原因。
     三份各改一遍必然走样，所以样式收在这里，三处共用同一套。

   ★ 底槽为什么用 --app-line 而不是原来的 --app-card-2 ★
     --app-line 是「沟」的颜色：浅色 #EBEDF0 比页面底(#F7F8FA)
     和卡片(#FFFFFF) 都深一档，选中块浮在上面一眼可见；
     深色 #2E2E31 比页面底(#000000)亮、比卡片(#1C1C1E)略亮，
     同样是可见的凹槽。

   ★ 深色下为什么要单独覆盖 ★
     深色界面的层级语义是「越亮越靠前」，跟浅色正好相反：
     底槽若照搬 --app-line(#2E2E31)，它比选中块要用的颜色还亮，
     选中态反而像被按下去。所以深色把底槽换成 --app-bg-2(#0D0D0F)、
     选中块提亮到 --app-card-2(#2C2C2E)，「选中 = 更亮」才成立。
     底槽比卡片(#1C1C1E)更暗，凹槽在卡片里也看得出来；
     在纯黑的页面底(#000000)上则靠那 1rpx 的 --app-line 描边
     把控件边界勾出来 —— 所以边框在深色下不是装饰，
     是底槽可见性的保证，不能省。

   ★ 选中块为什么不直接填主题色 ★
     6 套预设里有暖橘(#FF8F1F)、收支绿(#07C160)这类偏亮的颜色，
     白字或主题色字压在上面达不到对比度要求。
     而「白底 + 深字 + 阴影」在 6 套主题、深浅两种模式下都成立，
     也正是 iOS 分段控件的表达方式（选中 = 浮起一格）。

   ★ 为什么同时定义 .mode-toggle/.mode-tag 和 .seg-toggle/.seg-item ★
     components/DateFilterBar.vue 里的 .mode-toggle/.mode-tag 被
     scripts/test-date-mode-toggle.mjs 逐字断言，不能改名；
     另外两处用语义中性的 .seg-*。两组名字共用同一批规则，
     保证「同一个控件两种叫法」不会长成两副样子。
*/

.seg-toggle,
.mode-toggle {
  display: flex;
  align-items: center;
  gap: 4rpx;
  padding: 4rpx;
  border: 1rpx solid var(--app-line);
  border-radius: 16rpx;
  /* 底槽实心填充：只靠边框的话，浅色下槽内仍是页面底色，等于没有底 */
  background-color: var(--app-line);
  /*
   * 选中块的阴影不能复用 --app-shadow（那是给卡片的 0 2rpx 16rpx）：
   * 16rpx 的模糊半径远大于底槽 4rpx 的留白，白块的投影会溢出到
   * 控件外面，在页面底上糊出一圈灰边。
   *
   * ★ 这里是全项目少数需要直接写 rgba 的地方 ★
   *   因为「色块自身要浮起」没法定成一个通用色值 ——
   *   浅色下要极轻（重了像脏），深色下要够重（轻了看不见），
   *   所以只在本控件内部用一个局部变量分档，不污染全局 token。
   *   用 --seg-* 而不是 --app-* 前缀，就是为了表明它只管这一个控件。
   */
  --seg-shadow: 0 1rpx 6rpx rgba(0, 0, 0, 0.10);
}

.seg-item,
.mode-tag {
  /*
   * text 元素默认是 inline，纵向 padding 不撑高度；
   * 这里显式 flex 居中，选中块的底色才是一整块、而不是压在文字腰上。
   * text-align 留着是兜底：某些机型的 uni-text 会忽略 flex 的居中。
   */
  display: flex;
  align-items: center;
  justify-content: center;
  text-align: center;
  font-size: 24rpx;
  line-height: 1.4;
  color: var(--app-text-2);
  /*
   * ★ 纵向内边距从 10rpx 收到 6rpx（用户第二轮反馈）★
   *   用户说「tab 切换栏及下面的组件」都占地方太多 ——
   *   「下面的组件」是 52rpx 那两行，「切换栏」就是这里。
   *
   *   36rpx 文字 + 12rpx 内边距 = 48rpx 高，再加上 .mode-toggle 的
   *   4rpx padding 和 1rpx 边框 ≈ 58rpx，比原来（约 66rpx）矮一档。
   *   ★ 这个改动会同时影响统计页分段切换和分类管理页的支出/收入切换 ★
   *   它们是同一套全局样式（见本段注释），三处一起收紧才是一致的。
   */
  padding: 6rpx 20rpx;
  border-radius: 12rpx;
  /* 过渡只为让「切换」有一下反馈，时长压短，不影响连续点击 */
  transition: background-color 0.16s ease, color 0.16s ease, box-shadow 0.16s ease;
}

.seg-item.active,
.mode-tag.active {
  background-color: var(--app-card);
  color: var(--app-text);
  font-weight: 500;
  /* 选中块必须有阴影：白块与底槽的色差靠它补足「浮起」的层级（见上） */
  box-shadow: var(--seg-shadow);
}

/* 深色：底槽压暗、选中块提亮，恢复「选中 = 更亮」的层级 */
.wot-theme-dark .seg-toggle,
.wot-theme-dark .mode-toggle {
  background-color: var(--app-bg-2);
  /* 黑底上的白块不需要柔光，投影加重一点才有「扣在槽里」的实体感 */
  --seg-shadow: 0 1rpx 8rpx rgba(0, 0, 0, 0.55);
}

.wot-theme-dark .seg-item.active,
.wot-theme-dark .mode-tag.active {
  background-color: var(--app-card-2);
}

/*
 * 宽版：整行铺满、两项平分宽度（DateFilterBar、分类管理页）
 *
 * DateFilterBar 的包裹层被测试断言必须叫 .mode-toggle（不能加修饰类），
 * 所以宽版规则直接挂在 .mode-toggle 上；分类管理页用 .seg-toggle--block。
 *
 * ★ 高度写死而不是靠 padding 撑 ★
 *   它必须与 DateFilterBar 下面那两行（.drp-bar / .custom-row）**严格等高**，
 *   否则切 tab 时下面的内容会上下跳一下。
 *   靠 padding 算的话会随字体行高浮动，做不到。
 *   line-height 与高度取同一个值：flex 居中是主手段，
 *   某些机型的 uni-text 不认 flex 居中时靠它兜底。
 *
 * ★ 62rpx 改成 42rpx（用户第二轮反馈）★
 *   用户原话：「我并没有觉得你把『年月日筛选』和『自定义筛选』
 *   这个 tab 切换栏及下面的组件的高度缩短了，你缩短一点，
 *   我感觉它在全部交易页面和这个统计页面占的位置有点多了」。
 *
 *   计算：下面那两行从 72 收到 52rpx，
 *   底槽上下 padding 4+4、描边 1+1 共 10rpx，52 - 10 = 42rpx。
 *   字号从 26 收到 24rpx（行高约 34rpx），42rpx 里仍然竖向居中、不贴边。
 */
.mode-toggle .mode-tag,
.seg-toggle--block .seg-item {
  flex: 1;
  height: 42rpx;
  line-height: 42rpx;
  font-size: 24rpx;
  padding: 0;
}

/* 紧凑版：卡片标题右侧的小尺寸（统计页，两组并排，宽度要省着用） */
.seg-toggle--sm .seg-item {
  font-size: 22rpx;
  padding: 6rpx 18rpx;
}

/**
 * ============================================================
   输入框（uni-input）兜底样式
   ============================================================

   ★ 为什么要全局补这一条 ★
     App 端 <input> 编译成 <uni-input> 包装元素，内部结构是
       uni-input > .uni-input-wrapper > .uni-input-input（真正的 <input>）
     框架默认样式里内部各层都是 width:100%，但 uni-input 自身没有
     min-width 约束 —— 放进 flex 行时默认 min-width:auto
     （最小宽度 = 内容宽度），文本一长就把整行撑开，
     可视宽度被内容撑满、按钮被挤出去，看起来就是
     「文本被遮住、还滑不动」（AI 速记输入条踩的就是这个坑）。

   ★ 为什么全局只写 flex / min-width，不写 width: 0 ★
     width: 0 是让 flex 项按容器分配空间的关键，但它**只在父级是
     flex 容器时才安全**。本项目有一批输入框的父容器是普通块级：
       · components/AppDialog.vue 的 prompt 输入框
         （.app-dialog__input-wrap 只有 padding，不是 flex）
       · pages/txn/list.vue 的关键词搜索
         （.filter-section 是普通块级）
     这类输入框靠「块级撑满」工作，全局写 width: 0 会把它们压成 0 宽、
     直接看不见。所以 width: 0 只写在**确认为 flex 行**的组件里
     （QuickAddBar 的 .bar-input、聊天页的 .chat-input）。

     而 flex / min-width 这两条是全局安全的：
       · flex  只对 flex 项生效，父级不是 flex 时被浏览器忽略；
       · min-width: 0 只是解除「最小宽度 = 内容宽度」，
         块级元素本来就会撑满，写了一点副作用都没有。
     所以这两条可以放心全局给，当作所有输入框的兜底。

   ★ 只针对 uni-input / .uni-input-* ★
     不写成 input / textarea 之类的宽泛选择器，
     免得波及 picker、textarea 等其它控件。
*/
uni-input {
  flex: 1;
  min-width: 0;
}

/* 内部输入区宽度跟随容器，溢出交给原生横向滚动 */
uni-input .uni-input-wrapper {
  width: 100%;
  overflow: hidden;
}

uni-input .uni-input-input {
  width: 100%;
}

/**
 * 头像图片：任何主题下都保持原色
 *
 * ★ 用户反馈 ★
 *   深色模式里头像被反色，用户要求「头像保持原状」。
 *   头像属于用户内容，不应该参与主题反色 / 自动暗化。
 *   这里先清掉任何可能的 CSS 滤镜、混合模式作为兜底；
 *   真正生效的是下面头像容器的 color-scheme: dark ——
 *   它阻止 Android WebView 的强制深色把头像当图片反色。
 */
.profile-avatar,
.avatar-wrap,
.wd-avatar,
.avatar-img,
.wd-avatar .wd-img__image {
  filter: none !important;
  -webkit-filter: none !important;
  forced-color-adjust: none;
}

.wd-avatar .wd-img__image,
.avatar-img {
  opacity: 1 !important;
  mix-blend-mode: normal !important;
}

/**
 * ★ 关键修复：头像在深色模式下被 Android WebView 反色 ★
 *
 *   现象：同一张头像在个人信息页显示正常，在首页 / 我的页
 *   却像负片一样（深色头发变白、肤色变暗）。
 *   原因不是 CSS filter，而是 WebView 的「强制深色 / 自动暗化」
 *   把头像当成需要反色的图片处理了；computed style 里看不到 filter。
 *
 *   color-scheme: dark 明确告诉 WebView：
 *   这个头像区域已经是深色内容，不要再做自动反色。
 *   只加在头像容器上，不影响页面其它区域的自动暗化。
 */
.wot-theme-dark .wd-avatar,
.wot-theme-dark .profile-avatar,
.wot-theme-dark .avatar-wrap,
.wot-theme-dark .avatar-img {
  color-scheme: dark;
}

/**
 * ============================================================
   右滑操作区：让多个按钮横向排列
   ============================================================
 *
 * wot-design-uni 的 wd-swipe-action 只给 __left / __right 定位于两侧，
 * 没有给 display:flex。我们每个右滑区通常放「编辑 + 删除」两个 <view>，
 * 默认块级布局会把删除按钮排到编辑下面、超出 100% 高度被裁掉 ——
 * 用户实际只能看到「编辑」，以为没有删除按钮。
 *
 * 这里统一改成横向 flex：所有页面的右滑操作区都一次修好。
 */
.wd-swipe-action__left,
.wd-swipe-action__right {
  display: flex;
  align-items: stretch;
}

/* 过渡动画 */
.fade-enter-active, .fade-leave-active {
  transition: opacity 0.2s ease;
}
.fade-enter-from, .fade-leave-to {
  opacity: 0;
}
</style>
