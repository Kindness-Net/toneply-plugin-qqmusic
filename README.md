# Toneply · QQ 音乐

在 Toneply 里搜索 QQ 音乐的单曲、歌单、专辑和歌手，浏览评论，查找歌曲的封面、逐行歌词与译文。播放通过 QQ 音乐官方页面打开。

**v0.1.0 · build 3 · Toneply API 1.0**　适用于 Toneply v0.1.1 的 `sources` 运行时。本文说明当前源码的能力。公开目录中的旧构建不包含下述全部功能。

## 可用功能

| 场景 | 行为 |
| --- | --- |
| 发现 | 热门歌单、精选推荐、热门歌手、分组歌曲榜、全球榜。进入栏目时才读取该页 |
| 搜索 | 输入时只请求一次 Smartbox。提交后独立搜索单曲、歌手、专辑和歌单，按平台原始位置翻页 |
| 专辑和歌单 | 歌单、榜单、专辑与歌手曲目每次取 100 条，最多检查 10,000 个位置，按来源顺序去重 |
| 评论 | 每页请求 25 条公开评论。使用该歌曲的分页游标，保留昵称、正文、点赞数与点赞标记 |
| 封面与歌词 | 查找封面与平台提供的可读 LRC 及译文。仅在版本匹配时应用，未提供可读文本时留空 |

插件没有登录、云端写入、站内播放与下载入口。游客搜索偶尔会被平台拒绝，届时本次查询停止，不换账号、换源或以建议结果代替完整搜索。

## 链接和数据

- 单曲编号使用 `qqmusic:<数字编号>`，榜单与歌单分区编号。歌曲、专辑与歌手分享链接优先使用已核对的 MID。
- 匹配其他来源的曲目时，用户确认后只提交曲名和歌手，专辑、时长留在本机核对。识别到文件路径、网址或歧义版本时停止。歌词请求按数字编号核对 MID，不尝试解密或额外请求其他版本。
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

如需完整检查公开曲库，单独执行以下命令。它会向 QQ 音乐发送固定的公开查询，检查榜单、歌单、搜索、分享链接、曲目详情和评论翻页。测试不请求音频、歌词或图片，不打开外部网页。默认的离线测试还会连续停用和启用 100 次，检查未决请求和超时计时器是否都已释放。

```sh
sh scripts/metadata.sh
```

## 社区实现对照

参考 [Lorpaves 的搜索与目录实现](https://github.com/Lorpaves/mygo-music-qqmusic/blob/478c5c0949b1/index.js)、[榜单和分页回归](https://github.com/Lorpaves/mygo-music-qqmusic/blob/478c5c0949b1/browse.test.mjs)、[Amamiya23 的能力说明](https://github.com/Amamiya23/mygo-music-qq-plugin/) 及[混合音源的独立会话设计](https://github.com/hiSlowMo/neteaseXqqmusic/blob/459f4c02f430/README.md)。本仓按现有公开接口独立实现，补查非歌曲榜单、错误 MID、受限详情和未知页面。未引入社区代码、账号、播放或云端写入功能。
