# 昨日的明天 · YESTERDAY'S TOMORROW

一间停在 1999 年 12 月 31 日 23:58 的中国客厅。  
不是图片的视差层，而是可以走进去的真实 Three.js 3D 房间：旧电脑、显像管电视、照片、相册、手帕、挂历、书、录音机、台灯、一扇起雾的窗和墙上的壁画，都是从客厅进入内容的入口。

![昨日的明天 · 桌面端主场景](preview/home.png)

> Demo 中「林默」的人名、经历、故事、信件与照片说明均为虚构示例，不代表真实人物；上线前请在管理后台换成自己的内容。  
> 两张参考画面由需求方提供，其余照片裁切、日历与版式素材由脚本生成，详见文末。

## 立即体验

**需要 Node.js 18+**（内置模块服务器，不需要 `npm install`，不需要构建，不依赖联网）。Three.js 已随项目放在 `vendor/three/`，字体使用系统自带中文字体。

```powershell
# 在项目根目录：
node server.mjs
# Windows 也可以双击
start.bat
# 或
启动客厅.bat
```

浏览器打开 **<http://127.0.0.1:5173/>**。  
管理后台：**<http://127.0.0.1:5173/admin.html>**。

**首次启动**：后台会请你亲手设置管理员密码（至少 8 位）。没有默认密码，也没有任何密码提示；设置后只有你知道。密码只以 scrypt 加盐哈希保存在服务器，可在后台「账户与密码」里修改。忘记时只能在服务器本机运行 `node scripts/reset-admin-password.mjs` 重置并重启服务器。

**私有留言**：客厅顶栏「留言」，或个人简介里的「留一句话」，会打开留言表单。访客提交后只写入服务器 `data/messages.json`；网页不公开显示留言，也没有公开读取接口，只有登录后台的你能在「留言箱」看到。后台每 25 秒自动检查一次。

不要直接双击 `index.html`：ES Modules、3D 资源和后端都需要通过 HTTP 访问。`node server.mjs` 默认只监听 `127.0.0.1`；让其他人访问及安全部署见 [使用与部署](docs/使用与部署.md)。

### 操作方式

| 动作 | 桌面 | 触屏 |
| --- | --- | --- |
| 环视客厅 | 左键拖动、方向键 / WASD | 单指拖动 |
| 推近 / 拉远 | 滚轮、`+` / `-`、底部 − / + | 双指缩放、底部 − / + |
| 有限移动 | 底部左右按钮 / A D W S；Shift+拖动或右键拖动可平移 | 底部左右按钮 |
| 点击旧物 | 悬停高亮 + 提示，点击后镜头推近 | 轻点；也可用右上角「旧物」清单 |
| 返回 | Esc、面板里的「返回房间」 | 面板里的「返回房间」 |
| 窗户擦雾 | 左键在玻璃上拖动擦开；右键或 Shift 拖动换个观察角度 | 单指拖动擦雾，双指拖动换角度 |
| 复位 | 底部「复位」 | 底部「复位」 |

键盘还可以用 `Tab` 聚焦到「旧物」按钮，用清单进入所有物件。照片全屏查看支持 `←` / `→` 切换、`Esc` 关闭、移动端左右滑动；第一次按 `Esc` 只关闭全屏照片。

## 私人后台、密码与留言通道

- `/admin.html`：独立后台，只有输入正确管理员密码才拿得到 `HttpOnly; SameSite=Strict` 会话 cookie。
- 首次设密只允许在服务器本机（本机地址 + `localhost`/`127.0.0.1` Host）；公网域名即使反代到本机也看不到设密表单。可用 `ALLOW_FIRST_RUN_SETUP=1` 显式放开（不推荐）。
- 修改密码：后台「账户与密码」。改密后所有其他旧会话立即失效，当前标签页自动换发新会话。
- 留言入口：顶栏「留言」、个人简介面板里的按钮。访客看不到已有留言；`GET /api/messages`、`PATCH`、`DELETE` 均要求管理员会话。
- 后台「留言箱」：未读徽标、25 秒轮询、手动刷新、标记已读/未读、全部已读、删除；留言只保存在服务器，不进入公开 `content.json`。
- 数据文件（不通过静态网址暴露）：`data/admin.json`、`data/content.json`、`data/messages.json`、`data/.session-secret`。请整体备份 `data/`，不要公开 `.session-secret`。
- 公开留言入口有基础防滥用：6 条 / IP / 10 分钟、隐藏蜜罐字段、长度上限 1000 字；登录失败 8 次 / IP / 15 分钟。反代部署建议再配合 HTTPS、WAF / Turnstile 和真实 IP 传递配置。

## 已经实现的内容

- **真实 3D 客厅**：程序化建模的家具、桌面物件、窗帘、窗框、灯具、春联、福字、挂历、绿植、吊灯和灯笼；带阴影的暖色灯光、电视冷光与窗外冷光。
- **射线点击**：`THREE.Raycaster` 与真实网格求交，13 个稳定物件 id 绑定到动作；悬停有 `OutlinePass` 细高亮和操作提示，不依赖屏幕坐标热点。
- **镜头系统**：限制范围的轨道环视、推近、有限平移、复位；点击后平滑推近，`Esc` 或返回按钮回到原来的房间视角。
- **物件入口**：
  - 电脑 → 旧 Windows 风格个人简介（头像 + 简介 + 小事实 + 链接）
  - 电视 → 场景构思、网站理念、图片与可替换视频
  - 照片 → 《雾中旧城》桌面铺图作品集
  - 相册 → 《灯火可亲》网格作品集
  - 手帕 → 《昨日的明天》图文叙事作品集
  - 挂历 → 《最后一张日历》横向画廊
  - 书 → 随笔列表与阅读视图
  - 录音机 → 声音面板（总音量 / 暂停 / 每条音轨独立开关与音量 / 自定义音轨的手动播放）；进入客厅会尝试自动播放 BGM 与白噪音
  - 台灯 → 开关与亮度
  - 窗 → 推近、起雾、擦雾、缓慢再起雾
  - 墙上壁画 → 《山河入梦》独立作品集（真实 3D 画框与可替换贴图）
- **窗外城市**：不同距离的旧居民楼、屋顶水箱、天线、电线、街灯、小卖部招牌与暖色亮窗；950 个 3D 雪粒；使用 `FogExp2` 形成远近层次。
- **烟花**：从远处屋顶线后升起、球面绽放、受重力和阻力衰减、消散；绽放瞬间用真实 `PointLight` 短暂照亮楼体和室内。等虚拟时钟走到 `2000.01.01 00:00:00` 时会触发一小段烟花终章。
- **玻璃擦雾**：雾气是绑定在窗玻璃 3D 平面上的一张纹理，射线命中平面后用 UV 坐标擦除；支持任意观察角度、单次点击擦开、拖动连续擦、重新起雾和缓慢再起雾。
- **作品集**：4 种可插拔展示形式（Grid / Ribbon / Scatter / Narrative）、全屏照片、键盘与滑动切换、触碰水波/轻微波动反馈；新增作品集不需要改 3D 场景。
- **私人内容管理后台**（`admin.html` + `server.mjs`）：首次亲手设密（没有默认口令或提示）、可改密、退出登录；个人简介与头像、电视内容、作品集与照片增删排序、字段编辑与展示形式、随笔、物件绑定、素材管理、音轨触发/循环/间隔/淡入淡出、默认台灯与音量、配色、VHS / 波纹 / 再起雾开关、模型来源；支持服务器保存、JSON 导入导出、恢复默认、SSE 跨设备自动刷新。
- **私有留言通道**：公开的留言表单（顶栏 + 简介面板）→ 只有管理员会话能读的后台「留言箱」；访客看不到已有留言，API 与静态白名单都不暴露 `data/messages.json`。
- **素材管理**：后台「素材管理」统一上传 JPG / PNG / WebP 图片、MP3 / WAV / OGG 音频、MP4 / WebM 视频；可预览、改标题、替换（保持同一独立路径）、删除、上下排序；后台所有图片字段上传后也进入同一素材库，不再把大图塞进 `content.json`。
- **可配置声音系统**：默认 5 条独立音轨（BGM、白噪音、电视、窗户、电脑），支持任意新增音轨、路径、音量、开关、循环、重复间隔、触发方式、绑定任意物件和淡入淡出；BGM / 白噪音进首页自动尝试播放，浏览器拦截时显示一次简洁「开启声音」门，点击后统一启动。电视整段播完后等待 30 秒再播（可改）；窗户 / 电脑点击时播放；自定义音轨可手动播放。
- **3D 壁画作品集**：新增 `OBJ_mural` / 程序化壁画，挂在后墙，独立镜头预设 `mural`，点击后推近并展开《山河入梦》作品集；可单独改作品集标题、照片、视频、展示形式与 3D 墙面贴图；在「物件绑定」里可把它指向任何作品集。
- **影像作品板块**：电视面板新增 `tv.videos[]` 多视频列表——《灯下 · AI 短片》与《林间 · 实拍短片》各自有封面、播放器、介绍文字、时长标签和 4 张带说明的剧照截图；可在后台逐项增删、排序、改字、换视频 / 封面 / 剧照。**任意视频开始播放时，整个客厅的 BGM、背景音、电视、电脑等 Web Audio 声音会被淡出静音；暂停、结束或关闭视频后恢复；同时只允许一个视频播放。**
- **两个新的可点击作品集入口**：`shelfBooks`（右墙书架上叠放的三本画册）→《书架上的画册》；`wallGallery`（左墙三幅小画中最靠近门口的《晚归》）→《三幅小画》。二者都是真实程序化 3D 网格 + 射线点击 + 独立镜头预设，后台「物件绑定」可改目标作品集；GLB 也已重新导出 `OBJ_shelfBooks` / `OBJ_wallGallery`。
- **可替换素材**：`assets/` 下保留独立文件路径；音频默认文件在 `assets/audio/`、壁画在 `assets/murals/`、视频在 `assets/videos/`（含自动截取的 poster / 剧照），上传素材在 `assets/uploads/`。GLB 房间、可编辑 `.blend`、配色表、程序化纹理与所有默认音效生成脚本也随项目保留。
- **时空隧道开场**：独立 WebGL 画布里的写实透视隧道（椭圆光环、三层星点视差、近景星轨、沿深度弯曲的中线和柔光），播放完或点右上角「跳过开场」后经加速白光平滑淡入客厅；时长、速度、密度、扭曲和配色全部在 `src/config/experience.js`。
- **内容清理与界面收敛**：占位标题 / 未命名文字 / 默认介绍从内容和渲染模板里清理；没有文字或目标的标题、段落、脚注、空章节和空物件入口直接隐藏（`src/content/availability.js`）；点击照片水波纹及其动画、装饰性 VHS 时间码与加载角标已移除。
- **防误存 / 复制保护**：公开页面禁用文字选择与复制、右键保存、图片拖拽、Ctrl+S/U，视频隐藏下载按钮并禁用画中画。注意这只是**页面层面的威慑**，浏览器无法真正阻止截图、录屏或直接抓取已加载的图片 / 视频。
- **暖夜灯光**：降低木地板 / 木家具粗糙度产生柔和反光，增加两盏低强度暖色反射光、更柔和的吊灯阴影与稳定的夜色填充；数值集中在 `src/config/experience.js → lighting`。
- **移动端**：触屏单指环视/擦雾、双指缩放/换角度、竖屏重新取景、全屏内容面板、全屏照片和 44px 左右的触控按钮。

## 预览

| | |
| --- | --- |
| ![照片作品集：桌面铺图](preview/panel-gallery-scatter.png) | ![个人简介](preview/panel-profile.png) |
| 《雾中旧城》· 桌面铺图 | 旧电脑里的个人简介 |
| ![窗雾](preview/panel-window-fog.png) | ![电视](preview/panel-tv.png) |
| 推近窗户 / 擦开一小块雾 | 电视里的场景构思 |
| ![影像作品与剧照](preview/video-works.png) | ![后台影像作品编辑器](preview/admin-video-works.png) |
| 两部影像作品：播放器、文字、计时标签与 4 张剧照 | 后台逐部编辑视频、文字与剧照 |
| ![时空隧道开场](preview/intro-tunnel.png) | ![暖夜灯光下的客厅](preview/home-final.png) |
| 《昨日的明天》时空隧道开场 · 可跳过 | 暖光 / 自然阴影 / 木反光调整后的客厅 |
| ![手机首页](preview/mobile-home.png) | ![手机作品集](preview/mobile-gallery.png) |
| 竖屏客厅（单指环视 / 双指缩放） | 竖屏全屏作品集 |

## 项目结构

```text
.
├─ index.html                  入口页面（importmap + 语义化 HUD）
├─ admin.html                  独立内容管理入口
├─ server.mjs                  Node 后端：静态站点、密码认证、内容 API、私有留言、SSE
├─ styles.css                 主界面 / 面板 / 作品集 / 响应式样式
├─ data/                       运行时数据（不纳入 git；首次启动自动创建）
│  ├─ admin.json               scrypt 密码哈希（无明文）
│  ├─ content.json             服务器保存的内容（默认由 defaultContent.js 播种）
│  ├─ messages.json            只给管理员看的留言
│  └─ .session-secret          会话签名密钥（请随 data 一起备份且不要外传）
├─ src/
│  ├─ main.js                  启动与帧循环，组合各模块
│  ├─ config/scene.js         相机初始值、限制、镜头预设、物件 id、动作类型
│  ├─ config/experience.js     开场隧道 / 暖夜灯光 / 防复制保护的可调参数集中配置
│  ├─ content/
│  │  ├─ defaultContent.js     可编辑的默认内容（全部结构）
│  │  ├─ availability.js       空内容直接隐藏（无文字的物件不进入清单 / 不可点击）
│  │  └─ store.js              /api/content 读取保存、深合并、SSE/Broadcast 同步、静态降级
│  ├─ effects/IntroSequence.js 时空隧道开场（独立 WebGL，自动 / 跳过 / 白光转场）
│  ├─ scene/
│  │  ├─ RoomBuilder.js        客厅、家具、装饰、物件与灯光
│  │  ├─ meshes.js             建模小工具
│  │  ├─ textures.js           木纹 / 墙面 / 地毯 / 楼体 / 年画 / 手帕等程序纹理
│  │  ├─ screens.js            电视与电脑动态画布
│  │  ├─ CityBuilder.js        窗外旧城、街灯、招牌、雪
│  │  ├─ Fireworks.js         烟花发射、绽放、照明与终章
│  │  ├─ WindowFog.js         3D 玻璃 UV 擦雾 / 再起雾
│  │  ├─ CameraRig.js         房间、聚焦、返回、窗口轻微换角度
│  │  └─ GlbRoom.js           可选 GLB 替换与回退
│  ├─ core/
│  │  ├─ InteractionController.js  指针 / 触摸 / 滚轮 / 键盘与动作分发
│  │  └─ VirtualClock.js      1999 → 2000 的虚拟时钟
│  ├─ audio/AudioEngine.js     Web Audio：四种可替换环境声
│  ├─ effects/PostFX.js        Bloom / Outline / VHS 颗粒、扫描线、颗粒、轻微色散
│  ├─ ui/
│  │  ├─ SiteUI.js             所有 DOM 层的状态与事件
│  │  ├─ panels.js             简介 / 电视 / 作品集 / 随笔面板模板
│  │  ├─ PhotoLightbox.js      全屏照片浏览器
│  │  ├─ dom.js                esc / safeUrl / 文件读取
│  │  └─ gallery/
│  │     ├─ registry.js        展示形式注册表
│  │     └─ styles/            grid / ribbon / scatter / narrative 四个插件
│  └─ admin/
│     ├─ main.js              管理后台逻辑
│     └─ admin.css
├─ assets/                     图像素材（参考图裁切、日历、头像、图片说明）
│  ├─ audio/                    bgm.wav / ambience.wav / television.wav / window.wav / computer.wav + custom/
│  ├─ videos/                   ai-video.mp4 / live-action.mp4 / 封面 + stills/ 剧照
│  ├─ murals/                   millennium-mural.jpg（默认壁画贴图）
│  └─ uploads/                  后台上传的素材（image / audio / video；不纳入 git）
├─ video/                      可选：把本地视频放这里，在后台填地址
├─ models/living-room.glb      Blender 脚本导出的可选替换模型
├─ blender/millennium-room.blend  可编辑 Blender 配套工程
├─ scripts/
│  ├─ reset-admin-password.mjs 本机终端重置管理员密码（输入不回显）
│  ├─ test_backend_api.mjs     后端 API 安全测试（37 项）
│  ├─ test_backend_ui.mjs      浏览器：首次设密 → 留言 → 留言箱 → 保存 → 改密
│  ├─ test_new_features.mjs    浏览器：音轨 / 自动播放门 / 3D 壁画 / 素材上传排序删除
│  ├─ test_assets_api.mjs      素材 API：上传、替换、排序、默认值、删除、未授权边界
│  ├─ test_sound_gate.mjs      模拟自动播放被拦：显示「开启声音」并点击解锁
│  ├─ make_audio.py            生成默认 5 条音轨（24k mono WAV）
│  ├─ make_mural.py            用 Pillow 画默认壁画贴图
│  ├─ make_worry_vacuum.mjs    把《担忧》做成模糊真空版电脑音效（Web Audio 离线渲染）
│  ├─ make_video_stills.mjs    用 Chrome 解码视频，自动截封面和 4 张剧照
│  ├─ make_assets.py           从两张参考图生成相册与日历素材
│  ├─ blender_build_scene.py   生成 .blend + GLB
│  ├─ test_site.mjs / test_mobile.mjs / test_views.mjs / make_previews.mjs
├─ docs/
│  ├─ 内容管理与数据模型.md
│  ├─ 开发与扩展指南.md
│  ├─ Blender与GLB.md
│  └─ 使用与部署.md
├─ vendor/three/               Three.js r188 与所需 addons（MIT）
└─ _sources/                   需求方提供的两张参考画面原件（不直接展示）
```

## 内容管理速览

1. 启动 `node server.mjs`（或双击 `启动客厅.bat`），打开 `/admin.html`。
2. 首次启动在页面里亲手设置管理员密码；之后用这个密码登录。没有默认密码或口令提示。
3. 「账户与密码」可以改密；忘记密码时在服务器本机运行 `node scripts/reset-admin-password.mjs` 并重启服务器。
4. 左侧「留言箱」查看访客从客厅「留言」入口发来的内容；「摄影作品集 / 电视 / 个人简介 / 物件绑定 / 音频与灯光 / 素材管理 / 外观与模型」修改客厅。
5. 点 **保存并同步**：内容通过 `PUT /api/content` 写入服务器 `data/content.json`，同时 SSE 让所有打开的客厅页面自动刷新。
6. 点 **打开客厅 ↗** 验收。数据存在服务器的 `data/`，所以换浏览器、换设备看到的是同一份内容；用「备份与重置 → 下载 JSON 备份」定期备份。

后端只用 Node 内置模块、零 npm 依赖；默认仅监听 `127.0.0.1`，数据存磁盘 JSON。对公网开放前请阅读 [使用与部署](docs/使用与部署.md) 的 HTTPS、反代、备份与对象存储建议。

## 扩展与二次开发

- **只加作品集**：在管理后台「摄影作品集 → 新建作品集」，然后把任意物件的「点击动作」设为 `gallery` 并选择这个作品集即可。无需改 3D、镜头或点击代码。
- **加作品集展示形式**：在 `src/ui/gallery/styles/` 新建模块并在 `styles/index.js` 注册；后台下拉框会自动出现。点击、全屏、键盘、切图不用重写。
- **加一个新物件**：在 `RoomBuilder` 建几何体并用 `_interactive(id)` / `_register(id, group)` 注册；在 `config/scene.js` 增加 id 与镜头预设；在管理后台的「物件绑定」配置动作和目标。
- **替换 GLB**：Blender / 其他工具导出 Y-up、米制、以客厅原点为原点的 GLB；可交互节点命名为 `OBJ_<id>`，动态屏幕命为 `SCREEN_tv` / `SCREEN_computer`。放到项目中，在管理后台「外观与模型 → 模型来源」切到 GLB 并填路径。加载失败会自动回退到程序化客厅。
- **改配色 / 材质**：后台「外观与模型」可改 12 个核心颜色；更细的纹理、粗糙度、发光与建模在 `src/scene/` 里。
- **替换音频 / 添加音轨**：在后台「音频与灯光」加一条音轨，填 `src`（用「素材管理」上传后复制路径，或 `assets/audio/...`）。触发方式 `enter` 是进入首页的环境音，`tv / window / computer` 是点击对应物件，`object` + `objectId` 可绑定任意 3D 物件，`manual` 在声音面板手动播放。`loop`、`interval`、`fadeIn`、`fadeOut`、`volume` 均可逐条设置；电视的 30 秒默认间隔就在 `audio.tracks[id=tv].interval`。旧的 `audio.channels` 只是兼容字段，不再用于播放。
- **改壁画**：后台「摄影作品集」选择 `mural`（《山河入梦》），在「墙上的壁画贴图」上传新图并保存；墙上的 3D 画框会换贴图。要换点击后打开的作品集，去「物件绑定 → mural → 打开哪个作品集」；要改照片 / 视频 / 展示形式，就在同一组作品集里编辑。
- **视频**：电视与任意作品集都有视频地址、封面、说明、循环设置；先到「素材管理」上传 MP4 / WebM，再把路径填进这些字段。
- **改镜头**：`src/config/scene.js` 的 `CAMERA.limits` / `CAMERA.focus` 是纯数据；如果搬动家具，对应调整 `focus` 的 `position` 与 `target`。

完整的英文代号中文说明见：

- [内容管理与数据模型](docs/内容管理与数据模型.md)：每个字段是什么、怎么增删排序、JSON 结构。
- [开发与扩展指南](docs/开发与扩展指南.md)：展示插件、点击动作、物件、镜头、声音、特效和 GLB。
- [Blender 与 GLB](docs/Blender与GLB.md)：`.blend` 工程、节点命名、重新导出与验证。
- [使用与部署](docs/使用与部署.md)：本地服务器、静态部署、MIME、持久化后端迁移、测试与已知限制。

## Blender 与 GLB

- 可编辑工程：[`blender/millennium-room.blend`](blender/millennium-room.blend)（Blender 4.5）。
- 可选替换房间：[`models/living-room.glb`](models/living-room.glb)。它包含 `Room_Interior` 集合里的 13 个 `OBJ_<id>` 节点与两个屏幕节点（包括 `OBJ_mural`、`OBJ_shelfBooks`、`OBJ_wallGallery`；已随 2026-12-30 重新导出）。
- 重新生成（在这台机器上用 D 盘的 Blender）：

  ```powershell
  D:\blender\blender.exe --background --factory-startup --python scripts\blender_build_scene.py
  ```

Blender 工程与程序化客厅共享同一套坐标和物件 id，但 Blender 版本是**可继续编辑的陪伴工程**，家具细节比 Three.js 默认版本少；网页默认仍使用程序化建模，不依赖 Blender 进程或 GLB 先加载成功。详见 [Blender 与 GLB](docs/Blender与GLB.md)。

## 测试

需要本机 Chrome 与 `playwright-core`（`devDependencies` 已声明，当前工作区已安装），后端测试还需要一个**全新的隔离数据目录**，避免动到你真实的 `data/`。若换机器：

```powershell
npm install

# 终端 A：用隔离数据启动测试服务器（端口 5176）。每换一类会写入数据的测试，请清空目录并重启。
$env:ROOM_DATA_DIR="$PWD\data-test3"; $env:PORT="5176"; node server.mjs
# 终端 B：全新服务器 → 新功能浏览器冒烟（首次设密 / 音频 / 壁画 / 素材）
$env:BASE_URL="http://127.0.0.1:5176"
npm run test:features      # 需约 3–4 分钟（软件渲染镜头推近较慢）
$env:TEST_ADMIN_PASSWORD="New-Feature-Test-Password-2026"   # test:features 设定的测试口令
npm run test:assets-api    # 素材 API：上传 / 替换 / 默认值 / 排序 / 删除 / 未授权 401
npm run test:gate          # 模拟浏览器拦截自动播放：出现「开启声音」并点击解锁

# 另起全新隔离数据目录后，再跑旧有流程：
npm run test:backend-api   # 37 项 API：首设密码、私有留言、内容保存、改密、限流
# 再清空数据目录 → test:backend-ui（首次设密 → 留言 → 留言箱 → SSE → 改密）
# 再另起一套干净数据目录 → test:site / test:mobile（射线、镜头、画廊等）
```

`test_backend_api.mjs` 与 `test_backend_ui.mjs` 会初始化并修改数据目录，所以**只能对隔离测试服务器运行**，不要把 `BASE_URL` 指向你保存真实密码和留言的服务器。`test_site` / `test_mobile` 需要默认内容的干净测试服务器。不同机器 Chrome 路径不同，可在各脚本顶部修改 `executablePath`。脚本在软件渲染的 Swiftshader 下会把模拟时间推进写进 `rig.update(0.05)` 循环里，因此在慢机器上仍然可以较快完成验证（首帧偶尔会超过一分钟）。

## 素材、字体与许可

- `_sources/reference-room.png`、`_sources/reference-city.png`：本轮需求方提供的两张风格参考图；`assets/photos/*.jpg` 中的 `home-*` 与 `old-town-*` 是它们的裁切 / 调色衍生，**仅作为虚构 Demo 影像**。
- `assets/photos/eve-*`、`calendar99-*`：由 `scripts/make_assets.py` 基于以上两张图裁切或排版生成，也是虚构视觉素材，不是历史档案。
- `assets/profile/avatar.svg`、`favicon.svg`：本项目内程序生成。
- 字体：使用系统自带 `KaiTi` / `SimSun` / `Microsoft YaHei` / `Consolas` / Georgia；不随项目分发字体文件。
- Three.js r188 与 addons：MIT，许可文件在 `vendor/three/build/LICENSE`（若缺失，以 Three.js 官方许可为准）。
- demo 内容中的「林默」与旧电脑、信、随笔等叙事均为虚构；若要公开上线，请替换成你自己的内容或取得相应授权。

## 已知限制（诚实说明）

- 管理后台是**单管理员**系统，没有多用户 / RBAC / 注册；首次设密默认只允许服务器本机。公开上线前必须按 [使用与部署](docs/使用与部署.md) 配好 HTTPS、`COOKIE_SECURE=1`、反向代理真实 IP 与备份。
- 数据是服务器上的 JSON 文件（`content.json` / `admin.json` / `messages.json` / `assets.json`）加上 `assets/uploads/` 文件。适合一个人维护的小站；并发编辑不会合并，留言箱只支持手动刷新 + 25 秒轮询，没有邮件/短信通知。内容 JSON 仍有 12MB 上限，但图片字段已改为保存素材路径，所以大图 / 音视频走素材库，不再塞进内容 JSON。
- 素材库单文件上限 200MB（`MAX_ASSET_MB` 可调）；文件存在本机 `assets/uploads/`（视频与剧照源文件在 `assets/videos/`），没有 CDN、转码或自动压缩音频 / 视频。备份时要同时备份 `data/` 和 `assets/` 下的实际素材；换服务器时只复制 `data/` 而忘了素材目录，图片 / 音轨 / 视频会出现空引用。
- 浏览器可能拦截进入首页时的自动播放；被拦截时会显示「开启声音」，访客点击一次后才会启动 BGM 与白噪音。访客关闭页面 / 刷新后是否还能自动播放取决于其浏览器策略，无法强制绕过。
- 登录限流与留言限流保存在进程内存中，重启服务器会清零；IP 取自直连 socket，不是 X-Forwarded-For。公开在反代后时，建议使用 UFW/Cloudflare 等在外层再加限流。会话是无状态 HMAC cookie（7 天），退出登录会清 cookie，但被窃取的旧 cookie 在过期或改密前仍有效；改密会让全部旧会话失效。
- 公开的留言 POST 接口没有验证码 / 内容审核 / 邮件通知；有蜜罐与 6 条 / 10 分钟 / IP 的限流，公开在互联网上时建议加 Cloudflare Turnstile 或 WAF。
- 仅当由 Node 后端（`node server.mjs`）访问时，内容跨设备同步、留言提交与后台登录才完全可用。如果误用纯静态托管，页面会降级到旧 localStorage 内容，留言会提示“留言服务还没有启动”；此时没有真正的私有后台。
- GLB 替换接口假定模型遵守本项目的坐标 / 节点命名。任意下载的 GLB 直接替换通常会出现相机预设对不上、缺少 `OBJ_` 节点或屏幕节点的情况；需要按 [Blender 与 GLB](docs/Blender与GLB.md) 调整。
- 页面不依赖 Blender 实时进程；Blender 是可选建模 / 导出环节。没有实现 Blender MCP 或后台常驻自动化，因为这是浏览器交付物而非桌面插件。
- 视频默认未内置，管理后台可填 MP4 / WebM 直链或嵌入页地址；示例未附带受版权保护的节目。
- 烟花和全屏 Bloom 对低端集显有开销；移动端已降低 pixelRatio（触屏封顶 1.5，桌面 1.7），可继续在 `src/main.js` 调低。
