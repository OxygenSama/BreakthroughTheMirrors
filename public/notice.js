;(function (root) {
  const version = 19
  const licenseVersion = "1.0"
  const html
    = "<p>破镜是独立开发的第三方客户端。请遵守学校和平台规则，只访问你有权使用的课程。未经授权，请勿传播课件、题目等课程资料。</p>"
      + "<p>破镜仅限非商业用途。分发或对外提供在线服务时，须按同一协议公开完整源码。仅供个人自用的修改无需公开。</p>"
      + "<p>登录凭据和对话在本机加密保存，运行日志在本机明文保存。使用 AI 时，题目、相关课件、听力转写和你发出的消息及附件会交给所选模型服务处理。联网搜索会向搜索服务发送关键词，部分数理概念可能补查维基百科。</p>"
      + "<p>破镜优先直连 GitHub 检查并下载更新。遇到网络故障时，第三方镜像 gh-proxy.com 仅用于查询公开版本和更新包信息，ghproxy.net 仅用于下载公开更新包。镜像可看到你的 IP 地址和请求路径。可在设置中关闭自动检查更新。</p>"
      + "<p>AI 生成的答案可能有误。预计正确率低于 100% 时，破镜可能随机改动部分客观题答案。自动交卷前会核对保存结果，实际得分以雨课堂批改为准。</p>"
      + "<p>软件可能出错。签到、作答和交卷结果请在雨课堂核对。使用雨课堂服务时，请遵守<a data-terms=\"agreement\" href=\"https://www.xuetangx.com/mobile-app/private-url?platform=ykt&amp;key=user_protocol\" target=\"_blank\" rel=\"noopener noreferrer\">《雨课堂用户协议》</a>和<a data-terms=\"privacy\" href=\"https://www.xuetangx.com/mobile-app/private-url?platform=ykt&amp;key=secret_url\" target=\"_blank\" rel=\"noopener noreferrer\">《隐私政策》</a>。</p>"
  const api = { version, licenseVersion, html }
  if (typeof module === "object" && module.exports)
    module.exports = api
  else root.pojingNotice = api
})(globalThis)
