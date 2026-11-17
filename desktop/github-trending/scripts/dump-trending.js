/**
 * 诊断脚本：用 Electron 的 net.fetch 抓取 GitHub Trending，统计条目数并落盘 HTML。
 * 运行：node_modules\electron\dist\electron.exe scripts\dump-trending.js
 */
const { app, net } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const URL = 'https://github.com/trending?since=daily';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) SimpliTools/1.0';

app.whenReady().then(async () => {
  try {
    const res = await net.fetch(URL, {
      headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' }
    });
    const html = await res.text();
    const rows = (html.match(/<article[^>]*Box-row/g) || []).length;
    const file = path.join(process.env.TEMP || app.getPath('temp'), 'trending-dump.html');
    fs.writeFileSync(file, html, 'utf8');

    // 验证 GitHub Trending 是否支持 page 参数
    const firstRepo = (src) =>
      (src.match(/href="\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)"/) || [])[1] || '';
    const p2Res = await net.fetch(`${URL}&page=2`, { headers: { 'User-Agent': UA, Accept: 'text/html' } });
    const p2Html = await p2Res.text();
    const p2Rows = (p2Html.match(/<article[^>]*Box-row/g) || []).length;

    // 顺带验证「全部」视图依赖的搜索接口
    const searchUrl = `https://api.github.com/search/repositories?q=${encodeURIComponent(
      'stars:>1000'
    )}&sort=stars&order=desc&per_page=30`;
    const searchRes = await net.fetch(searchUrl, {
      headers: { 'User-Agent': UA, Accept: 'application/vnd.github+json' }
    });
    const searchData = await searchRes.json();

    // 验证第二页确实换了内容
    const page2Res = await net.fetch(`${searchUrl}&page=2`, {
      headers: { 'User-Agent': UA, Accept: 'application/vnd.github+json' }
    });
    const page2Data = await page2Res.json();

    console.log(
      `RESULT ${JSON.stringify({
        status: res.status,
        bytes: html.length,
        rows,
        trendingFirst: firstRepo(html),
        trendingPage2Rows: p2Rows,
        trendingPage2First: firstRepo(p2Html),
        trendingPage2Same: firstRepo(html) === firstRepo(p2Html),
        searchStatus: searchRes.status,
        searchItems: Array.isArray(searchData.items) ? searchData.items.length : 0,
        searchFirst: searchData.items?.[0]?.full_name || '',
        page2Status: page2Res.status,
        page2Items: Array.isArray(page2Data.items) ? page2Data.items.length : 0,
        page2First: page2Data.items?.[0]?.full_name || '',
        searchMessage: searchData.message || '',
        file
      })}`
    );
  } catch (err) {
    console.log(`RESULT ${JSON.stringify({ error: err.message })}`);
  }
  app.quit();
});
