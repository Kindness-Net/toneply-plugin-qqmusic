# Toneply · QQ 音乐

在 Toneply 浏览 QQ 音乐公开榜单和推荐歌单，也可以搜索歌曲、专辑和歌手，或粘贴官方详情链接。选中结果后可打开相应的 QQ 音乐官方页面听歌。

**当前版本只提供公开曲库。** 未接入 QQ 登录、站内播放或在线歌词。搜索使用游客可见的建议列表，返回条数由平台决定。歌单搜索只筛选本次推荐中的标题和发布者，合集详情最多展示前 100 首。

**v0.1.0 · build 3 · Toneply API 1.0**　适用于 Toneply v0.1.1 的 `sources` 运行时。本文说明当前源码的能力。公开目录中的旧构建不包含下述全部功能。

## 发现与搜索

- 「QQ 音乐精选」显示热门歌单。「歌曲榜单」按平台分组展示巅峰榜、地区榜和特色榜，「全球榜」单独展示。两个页面都去除重复榜单和标为非歌曲的排行。每页只请求一次，来源名和栏目提供英文标题。
- 输入建议从一次 Smartbox 响应中挑选匹配的曲名、歌手和专辑名，不查询详情、不改写 MID 缓存。正式搜索在平台返回的短列表内取页，原始条目即使被过滤也计入偏移量，到达末页便停止。
- 单曲使用 `qqmusic:<数字编号>`，合集标记 `qqmusic` 来源，榜单与普通歌单分区编号。浏览其他来源不会清空会话，停用或卸载时清理本来源的缓存和待处理请求。

## 链接和数据

- 歌曲建议先显示，至多发出一次批量请求，为前 6 首补充专辑、封面和时长。详情不可用、数字编号不符或 MID 冲突时保留建议结果。歌单筛选在本地完成。
- 支持 `y.qq.com`、`i.y.qq.com`、`m.y.qq.com` 的 `/n/ryqq/` 和 `/n/ryqq_v2/` 下的单曲、歌单、榜单、专辑及歌手详情链接。数字 ID 可直接解析，MID 通过公开详情核对。最近 768 个编号映射仅存于内存。
- 通过 HTTPS GET 访问 `c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg` 和 `u.y.qq.com/cgi-bin/musicu.fcg`。封面使用 `y.gtimg.cn/music/` 与 `qpic.y.qq.com/music_cover/`。外部页面由宿主在用户操作后打开。

`Plugin.tsx` 负责注册、导航和注销，`source.ts` 是可独立编译的 Toneply 类型声明。`catalog.ts` 只向宿主返回可保存的元数据，`transport.ts` 限制每个响应为 2 MiB、单个请求为 9 秒。停用后取消请求、清理定时器与缓存，重新启用时按需加载。

## 安装

使用支持多音源的 Toneply，在来源设置中导入受信任的签名扩展包 `.nshpkg` 并启用。源码 ZIP 用于开发，不能直接安装。插件和宿主共享运行环境，安装前请核对 `nsh.json` 列出的权限。

本项目沿用 [MyGo Music 插件集](https://music.egoist.dev/plugins/) 按来源独立分发的方式，使用 [NSH 扩展](https://nsh.dev/zh-CN/docs/extensions/) 和 Toneply API 1.0。包标识为 `io.github.kiritoxdone.toneply.qqmusic`，宿主标识为 `io.github.kiritoxdone.toneply`。发布更新时保留标识并递增 `nsh.json` 中的 `build`。

## 开发和测试

准备 NSH 0.12.0 CLI 和 TypeScript 7.1.2，将 `nsh` 加入 `PATH`，将 `NSH_TSC` 设为本地 `tsc` 可执行文件的绝对路径。无需安装 npm 依赖。在仓库根目录执行下列命令。

```sh
nsh --offline check
nsh --offline test
sh scripts/verify.sh
```

`verify.sh` 会执行类型检查、普通和发布模式测试，再用临时密钥生成只适用于本插件的一天期测试证书，打包、验签并核对大小。退出时删除临时目录。正式版 Toneply 只接受由宿主信任的根签发的插件。

如需短时检查公开目录，运行 `sh scripts/metadata.sh --discovery`。脚本在独立临时项目中使用固定关键词和公开数据，限时 15 秒，核对搜索建议、首页栏目、来源 ID 和分页，日志只显示数量或本地错误提示。

如需完整检查公开曲库，单独执行以下命令。它会向 QQ 音乐发送固定的公开查询，检查榜单、歌单、搜索、分享链接和曲目详情。测试不请求音频、歌词或图片，不打开外部网页。默认的离线测试还会连续停用和启用 100 次，检查未决请求和超时计时器是否都已释放。

```sh
sh scripts/metadata.sh
```

## 社区实现对照

参考 [Lorpaves 的搜索与目录实现](https://github.com/Lorpaves/mygo-music-qqmusic/blob/478c5c0949b1/index.js)、[榜单和分页回归](https://github.com/Lorpaves/mygo-music-qqmusic/blob/478c5c0949b1/browse.test.mjs)、[Amamiya23 的能力说明](https://github.com/Amamiya23/mygo-music-qq-plugin/) 及[混合音源的独立会话设计](https://github.com/hiSlowMo/neteaseXqqmusic/blob/459f4c02f430/README.md)。本仓按现有公开接口独立实现，补查非歌曲榜单、错误 MID、受限详情和未知页面。未引入社区代码、账号、播放或云端写入功能。
