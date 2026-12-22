import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium, expect, test, type Browser, type Page } from '@playwright/test';

const PROTO = 'http';
const LOOPBACK = '127.0.0.1';
const APP_URL = `${PROTO}://${LOOPBACK}:45173`;
const ARTIFACTS_DIR = path.resolve(process.cwd(), 'artifacts');

const FORBIDDEN_MANUAL_COPY = [
  '按需扫码',
  '无需登录即可',
  '并发搜源中',
  '多源并发检索去重中',
  '已验证',
  '当前流节点',
  '自动双核',
  'WebCodecs+Wasm',
  'HLS/MSE',
  '核心 Wasm',
];

async function assertZeroManualJargon(page: Page): Promise<void> {
  const visibleText = await page.locator('body').innerText();
  expect(visibleText).not.toContain('\uFFFD');
  for (const banned of FORBIDDEN_MANUAL_COPY) {
    expect(visibleText).not.toContain(banned);
  }
}

function findCachedHeadlessShell(): string | undefined {
  const cacheRoot = path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright');
  if (!fs.existsSync(cacheRoot)) return undefined;
  const entries = fs
    .readdirSync(cacheRoot)
    .filter((d) => d.startsWith('chromium_headless_shell-'))
    .sort()
    .reverse();
  for (const dir of entries) {
    const candidate = path.join(
      cacheRoot,
      dir,
      'chrome-headless-shell-mac-arm64',
      'chrome-headless-shell'
    );
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

async function launchIsolatedPage(): Promise<{
  browser: Browser;
  page: Page;
  pageErrors: string[];
}> {
  const browser = await chromium.launch({
    executablePath: findCachedHeadlessShell(),
    args: [
      '--single-process',
      '--no-zygote',
      '--no-sandbox',
      '--disable-gpu',
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 860 },
  });
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });
  return { browser, page, pageErrors };
}

function generateTestMediaFixtures(outDir: string): { aesKey: Buffer } {
  fs.mkdirSync(outDir, { recursive: true });
  const m3u8Path = path.join(outDir, 'raw_main.m3u8');
  const raw1080pMp4 = path.join(outDir, 'raw_1080p.mp4');
  const aesKeyPath = path.join(outDir, 'enc.key');

  if (!fs.existsSync(m3u8Path)) {
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=640x360:rate=24',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:sample_rate=44100',
        '-t',
        '4',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-preset',
        'ultrafast',
        '-g',
        '24',
        '-c:a',
        'aac',
        '-f',
        'hls',
        '-hls_time',
        '2',
        '-hls_list_size',
        '0',
        '-hls_segment_filename',
        path.join(outDir, 'seg_%03d.ts'),
        m3u8Path,
      ],
      { stdio: 'ignore' }
    );
  }

  if (!fs.existsSync(raw1080pMp4)) {
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=1920x1080:rate=24',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=523:sample_rate=44100',
        '-t',
        '3',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-preset',
        'ultrafast',
        '-movflags',
        '+faststart',
        '-c:a',
        'aac',
        raw1080pMp4,
      ],
      { stdio: 'ignore' }
    );
  }

  let aesKey: Buffer;
  if (fs.existsSync(aesKeyPath)) {
    aesKey = fs.readFileSync(aesKeyPath);
  } else {
    aesKey = crypto.randomBytes(16);
    fs.writeFileSync(aesKeyPath, aesKey);
    const keyInfoPath = path.join(outDir, 'enc.keyinfo');
    fs.writeFileSync(
      keyInfoPath,
      `enc.key\n${aesKeyPath}\n00000000000000000000000000000001\n`,
      'utf-8'
    );
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=640x360:rate=24',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=660:sample_rate=44100',
        '-t',
        '4',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-preset',
        'ultrafast',
        '-g',
        '24',
        '-c:a',
        'aac',
        '-f',
        'hls',
        '-hls_time',
        '2',
        '-hls_list_size',
        '0',
        '-hls_key_info_file',
        keyInfoPath,
        '-hls_segment_filename',
        path.join(outDir, 'aes_seg_%03d.ts'),
        path.join(outDir, 'aes_child.m3u8'),
      ],
      { stdio: 'ignore' }
    );
  }

  return { aesKey };
}

test.describe('TVBox v2.0 Acceptance: 影视仓/OK影视 Standard UX + UC __puus Flush + Quark 原画 + Baidu Subfolder + Disguised/AES HLS', () => {
  let fixtureServer: http.Server;
  let fixtureOrigin = '';
  let mediaDir = '';
  let aesKeyBuf: Buffer = Buffer.alloc(16);
  let ucAuthFlushCalled = 0;
  let quarkRawDownloadCalled = 0;
  let baiduSubfolderShareListCalledWithShareId = 0;
  let disguisedPngTsServed = 0;
  let aesKeyServed = 0;
  let simulateShareExpiredOnSave = false;

  test.beforeAll(async () => {
    fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
    mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tvbox-v2-media-'));
    const generated = generateTestMediaFixtures(mediaDir);
    aesKeyBuf = generated.aesKey;

    fixtureServer = http.createServer(async (req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      const qIdx = (req.url || '').indexOf('?');
      const params = new URLSearchParams(qIdx >= 0 ? (req.url || '').slice(qIdx + 1) : '');

      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', '*');

      const readJsonBody = async (): Promise<Record<string, unknown>> => {
        const chunks: Buffer[] = [];
        for await (const ch of req) {
          chunks.push(Buffer.isBuffer(ch) ? ch : Buffer.from(ch));
        }
        if (chunks.length === 0) return {};
        try {
          return JSON.parse(Buffer.concat(chunks).toString('utf-8')) as Record<string, unknown>;
        } catch {
          return {};
        }
      };

      const serveMp4WithRange = (filePath: string) => {
        const stat = fs.statSync(filePath);
        const range = req.headers.range;
        if (range) {
          const m = /bytes=(\d+)-(\d*)/.exec(range);
          const start = m ? Number(m[1]) : 0;
          const end = m && m[2] ? Math.min(stat.size - 1, Number(m[2])) : stat.size - 1;
          res.writeHead(206, {
            'Content-Type': 'video/mp4',
            'Accept-Ranges': 'bytes',
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
            'Content-Length': end - start + 1,
          });
          fs.createReadStream(filePath, { start, end }).pipe(res);
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'video/mp4',
          'Accept-Ranges': 'bytes',
          'Content-Length': stat.size,
        });
        fs.createReadStream(filePath).pipe(res);
      };

      if (reqPath === '/tv') {
        const ua = String(req.headers['user-agent'] || '');
        if (!ua.toLowerCase().includes('okhttp')) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<!doctype html><html><body>导航伪装页</body></html>');
          return;
        }
        const rawConfig = `
          {
            "sites": [
              {
                "key": "home_recommend",
                "name": "热播推荐",
                "type": 1,
                "api": "./api/home_index",
                "searchable": 0,
                "quickSearch": 0,
                "indexs": 1
              },
              {
                "key": "mock_wogg",
                "name": "玩偶哥哥",
                "type": 3,
                "api": "csp_WoGGGuard",
                "searchable": 1,
                "quickSearch": 1,
                "ext": "${fixtureOrigin}"
              },
              {
                "key": "local_ffzy",
                "name": "非凡影视",
                "type": 1,
                "api": "./api/vod_ffzy",
                "searchable": 1,
                "quickSearch": 1
              },
              {
                "key": "local_lzi",
                "name": "量子资源",
                "type": 1,
                "api": "./api/vod_lzi",
                "searchable": 1,
                "quickSearch": 1
              }
            ],
            "lives": [
              {
                "name": "高清直播",
                "type": 0,
                "url": "./live.txt",
                "ua": "okhttp/3.15"
              }
            ]
          }
        `;
        const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        const b64 = Buffer.from(rawConfig, 'utf-8').toString('base64');
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(Buffer.concat([pngHeader, Buffer.from('**'), Buffer.from(b64)]));
        return;
      }

      if (
        reqPath === '/' ||
        reqPath.startsWith('/wogg-portal') ||
        reqPath.startsWith('/voddetail/') ||
        reqPath.startsWith('/index.php/vod/')
      ) {
        if (reqPath.includes('voddetail/kuangbiao.html')) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`
            <!doctype html><html><body>
              <div class="module-info-heading"><h1>狂飙</h1></div>
              <div class="module-info-tag">
                <a class="module-info-tag-link">2023</a>
                <a class="module-info-tag-link">中国大陆</a>
                <a class="module-info-tag-link">犯罪 / 剧情</a>
              </div>
              <div class="module-info-poster"><img src="${fixtureOrigin}/poster.svg" /></div>
              <div class="module-info-introduction-content">京海市一线刑警安欣与高启强二十年正邪较量。</div>
              <div class="module-row-info">
                <p>夸克网盘：https://pan.quark.cn/s/kuangbiao39</p>
                <p>UC网盘：https://drive.uc.cn/s/uckb39live</p>
                <p>百度网盘：https://pan.baidu.com/s/1bdkb39live?pwd=kb88</p>
                <p>阿里云盘：https://www.alipan.com/s/alikb39live</p>
                <p>123网盘：https://www.123684.com/s/p123-kb39live</p>
              </div>
            </body></html>
          `);
          return;
        }

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`
          <!doctype html><html><body>
            <div class="module-items">
              <div class="module-item">
                <div class="module-item-pic"><img data-src="${fixtureOrigin}/poster.svg" alt="狂飙" /></div>
                <div class="module-item-titlebox"><a class="module-item-title" href="/voddetail/kuangbiao.html" title="狂飙 4K臻彩杜比 全39集">狂飙 4K臻彩杜比 全39集</a></div>
                <div class="module-item-text">全39集</div>
              </div>
            </div>
          </body></html>
        `);
        return;
      }

      if (reqPath === '/pansou-mock/api/search') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: { merged_by_type: {} } }));
        return;
      }

      // UC QR login + strict `/1/clouddrive/auth/pc/flush` `__puus` minting & UC_PC_UA enforcement
      if (reqPath === '/uc-broccoli-mock/apps/ZY5qIZiK/routes/1hbcQwLhH') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<script>window.__UC_QR__="https://su.uc.cn/1_n0ZCv";</script>');
        return;
      }
      if (reqPath === '/uc-cas-mock/cas/ajax/getTokenForQrcodeLogin') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 2000000,
            data: { members: { token: 'mock_uc_qr_token_381_ok' } },
          })
        );
        return;
      }
      if (reqPath === '/uc-cas-mock/cas/ajax/getServiceTicketByQrcodeToken') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 50004001, message: 'waiting' }));
        return;
      }

      if (reqPath === '/uc-mock/1/clouddrive/auth/pc/flush') {
        const cookieHdr = String(req.headers['cookie'] || '');
        const uaHdr = String(req.headers['user-agent'] || '');
        if (
          !cookieHdr.includes('__pus=') ||
          cookieHdr.includes('stale_dead_puus') ||
          !uaHdr.includes('uc-cloud-drive')
        ) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              status: 401,
              code: 41001,
              message: 'require uc-cloud-drive & clean __pus without stale __puus',
            })
          );
          return;
        }
        ucAuthFlushCalled += 1;
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': '__puus=uc_flushed_puus_ok; Path=/; HttpOnly',
        });
        res.end(JSON.stringify({ status: 200, code: 0, data: {} }));
        return;
      }

      if (reqPath.startsWith('/uc-mock/1/clouddrive/')) {
        // Anonymous share token & share detail allowed without __puus
        if (reqPath.endsWith('/share/sharepage/token')) {
          const body = await readJsonBody();
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              status: 200,
              code: 0,
              data: { stoken: `uc_stoken_${String(body.pwd_id)}` },
            })
          );
          return;
        }
        if (reqPath.endsWith('/share/sharepage/detail')) {
          const episodes = Array.from({ length: 39 }, (_, idx) => {
            const epNo = String(idx + 1).padStart(2, '0');
            return {
              fid: `uc_fid_ep_${epNo}`,
              file_name: `狂飙.S01E${epNo}.2160p.mp4`,
              dir: false,
              file: true,
              file_type: 0,
              size: 3_200_000_000,
              share_fid_token: `uc_tok_${epNo}`,
              pdir_fid: '0',
            };
          });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 200, code: 0, data: { is_owner: 0, list: episodes } }));
          return;
        }

        // Authenticated UC endpoints strictly enforce BOTH `__pus=`, `__puus=uc_flushed_puus_ok` AND `uc-cloud-drive` UA!
        const cookieHdr = String(req.headers['cookie'] || '');
        const uaHdr = String(req.headers['user-agent'] || '');
        if (
          !cookieHdr.includes('__pus=') ||
          !cookieHdr.includes('__puus=uc_flushed_puus_ok') ||
          !uaHdr.includes('uc-cloud-drive')
        ) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 401, code: 41001, message: 'require login [auth miss]' }));
          return;
        }

        if (reqPath.endsWith('/config') || reqPath.endsWith('/member')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 200, code: 0, data: { nickname: 'UC正式会员' } }));
          return;
        }
        if (reqPath.endsWith('/file/sort')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              status: 200,
              code: 0,
              data: {
                list: [{ fid: 'uc_tvbox_cache_dir', file_name: 'TVBox缓存', dir: true, file: false }],
              },
            })
          );
          return;
        }
        if (reqPath.endsWith('/share/sharepage/save')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 200, code: 0, data: { task_id: 'uc_task_01' } }));
          return;
        }
        if (reqPath.endsWith('/task')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              status: 200,
              code: 0,
              data: { status: 2, save_as: { save_as_top_fids: ['uc_saved_fid_01'] } },
            })
          );
          return;
        }
        if (reqPath.endsWith('/file/download')) {
          if (params.get('entry') !== 'ft') {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ status: 401, code: 41001, message: 'require entry=ft' }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              status: 200,
              code: 0,
              data: [{ download_url: `${fixtureOrigin}/media/raw_1080p.mp4` }],
            })
          );
          return;
        }
      }

      // Baidu subfolder share: root returns folder `isdir: 1`, `/api/shorturlinfo` returns `shareid`+`uk`,
      // and subfolder `/share/list` strictly requires `shareid`, `uk`, and `BDCLND`!
      if (reqPath === '/baidu-mock/s/1bdkb39live') {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Set-Cookie': ['BAIDUID=bd_anon_1; Path=/', 'PANPSC=psc_anon_1; Path=/'],
        });
        res.end('<html><body>百度网盘分享</body></html>');
        return;
      }
      if (reqPath === '/baidu-mock/share/verify') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ errno: 0, randsk: 'randsk_bd_ok%2B1' }));
        return;
      }
      if (reqPath === '/baidu-mock/api/shorturlinfo') {
        const shorturl = params.get('shorturl') || '';
        if (!shorturl.startsWith('1')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ errno: -3, err_msg: 'shorturl must include leading 1' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            errno: 0,
            shareid: 88812345,
            uk: 99967890,
            file_list: [
              {
                fs_id: 5001,
                server_filename: '狂飙 4K 全39集',
                path: '/狂飙 4K 全39集',
                isdir: 1,
                size: 0,
              },
            ],
          })
        );
        return;
      }
      if (reqPath === '/baidu-mock/share/list') {
        const isRoot = params.get('root') === '1';
        const dirParam = params.get('dir') || '';
        const shareIdParam = params.get('shareid') || '';
        const ukParam = params.get('uk') || '';
        const cookieHdr = String(req.headers['cookie'] || '');

        if (isRoot && !dirParam) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              errno: 0,
              share_id: 88812345,
              uk: 99967890,
              list: [
                {
                  fs_id: 5001,
                  server_filename: '狂飙 4K 全39集',
                  path: '/狂飙 4K 全39集',
                  isdir: 1,
                  size: 0,
                },
              ],
            })
          );
          return;
        }

        // Subfolder listing MUST carry shareid + uk + BDCLND (matching real pan.baidu.com)!
        if (shareIdParam !== '88812345' || ukParam !== '99967890' || !cookieHdr.includes('BDCLND=')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ errno: -2, err_msg: 'missing shareid/uk/BDCLND on subfolder' }));
          return;
        }

        baiduSubfolderShareListCalledWithShareId += 1;
        const list = Array.from({ length: 39 }, (_, i) => {
          const ep = String(i + 1).padStart(2, '0');
          return {
            fs_id: 9000 + i,
            server_filename: `狂飙.S01E${ep}.2160p.mp4`,
            path: `/狂飙 4K 全39集/狂飙.S01E${ep}.2160p.mp4`,
            size: 3_400_000_000,
            isdir: 0,
          };
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ errno: 0, list }));
        return;
      }

      // Aliyun & 123Pan share listing
      if (reqPath === '/ali-mock/v2/share_link/get_share_token') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ share_token: 'mock_ali_share_tok' }));
        return;
      }
      if (reqPath === '/ali-mock/adrive/v3/file/list_by_share') {
        const items = Array.from({ length: 39 }, (_, i) => {
          const ep = String(i + 1).padStart(2, '0');
          return {
            file_id: `ali_fid_${ep}`,
            name: `狂飙.S01E${ep}.4K.mp4`,
            type: 'file',
            size: 3_200_000_000,
          };
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ items }));
        return;
      }
      if (reqPath === '/pan123-mock/b/api/share/get') {
        const InfoList = Array.from({ length: 39 }, (_, i) => {
          const ep = String(i + 1).padStart(2, '0');
          return {
            FileId: 7000 + i,
            FileName: `狂飙.S01E${ep}.2160p.mp4`,
            Type: 0,
            Size: 3_100_000_000,
            Etag: `etag_${ep}`,
            S3KeyFlag: `s3_${ep}`,
          };
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 0, data: { Next: '-1', InfoList } }));
        return;
      }

      // Quark QR + `/auth/pc/flush` + Raw `file/download` (夸父原画 1080p high-res direct stream)
      if (reqPath === '/quark-mock/cas/ajax/getTokenForQrcodeLogin') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 2000000,
            data: { members: { token: 'mock_quark_qr_token_12345' } },
          })
        );
        return;
      }
      if (reqPath === '/quark-mock/cas/ajax/getServiceTicketByQrcodeToken') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 50004001, message: 'waiting' }));
        return;
      }
      if (
        reqPath === '/quark-mock/1/clouddrive/auth/pc/flush' ||
        reqPath === '/quark-mock/1/clouddrive/config'
      ) {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': '__puus=minted_quark_puus_ok; Path=/; HttpOnly',
        });
        res.end(JSON.stringify({ status: 200, code: 0, data: {} }));
        return;
      }
      if (reqPath === '/quark-mock/1/clouddrive/share/sharepage/token') {
        const body = await readJsonBody();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 200,
            code: 0,
            data: { stoken: `stoken_for_${String(body.pwd_id)}` },
          })
        );
        return;
      }
      if (reqPath === '/quark-mock/1/clouddrive/share/sharepage/detail') {
        const episodes = Array.from({ length: 39 }, (_, idx) => {
          const epNo = String(idx + 1).padStart(2, '0');
          return {
            fid: `fid_kb_ep_${epNo}`,
            file_name: `狂飙.S01E${epNo}.2023.2160p.WEB-DL.mp4`,
            dir: false,
            file: true,
            file_type: 0,
            size: 3_600_000_000,
            share_fid_token: `tok_ep_${epNo}`,
            pdir_fid: '0',
          };
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 200, code: 0, data: { is_owner: 0, list: episodes } }));
        return;
      }
      if (reqPath === '/quark-mock/1/clouddrive/file/sort') {
        const cookieHdr = String(req.headers['cookie'] || '');
        if (!cookieHdr.includes('__pus=')) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 401, code: 41001, message: 'not login' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 200,
            code: 0,
            data: {
              list: [{ fid: 'fid_tvbox_cache', file_name: 'TVBox缓存', dir: true, file: false }],
            },
          })
        );
        return;
      }
      if (reqPath === '/quark-mock/1/clouddrive/share/sharepage/save') {
        if (simulateShareExpiredOnSave) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 404, code: 41006, message: '分享已取消' }));
          return;
        }
        const saveBody = await readJsonBody();
        const reqFid = Array.isArray(saveBody.fid_list) ? String(saveBody.fid_list[0] || '') : '';
        const taskId = reqFid.includes('02') ? 'task_kb_save_02' : 'task_kb_save_01';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 200, code: 0, data: { task_id: taskId } }));
        return;
      }
      if (reqPath === '/quark-mock/1/clouddrive/task') {
        const tid = params.get('task_id') || '';
        const savedFid = tid.includes('02') ? 'saved_fid_kb_ep02' : 'saved_fid_kb_ep01';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 200,
            code: 0,
            data: {
              status: 2,
              save_as: { save_as_top_fids: [savedFid] },
            },
          })
        );
        return;
      }
      if (reqPath === '/quark-mock/1/clouddrive/file/download') {
        const uaHdr = String(req.headers['user-agent'] || '');
        const cookieHdr = String(req.headers['cookie'] || '');
        if (!uaHdr.includes('quark-cloud-drive') || !cookieHdr.includes('__puus=')) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 403, code: 41001, message: 'require electron ua & __puus' }));
          return;
        }
        const dlBody = await readJsonBody();
        const dlFid = Array.isArray(dlBody.fids) ? String(dlBody.fids[0] || '') : '';
        quarkRawDownloadCalled += 1;
        // Episode 2 simulates an exotic Dolby Vision Profile 7 / undecodable raw stream so Cloud HLS auto-rescue triggers!
        const targetMedia = dlFid.includes('02')
          ? `${fixtureOrigin}/media/undecodable_dv7.mp4`
          : `${fixtureOrigin}/media/raw_1080p.mp4`;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 200,
            code: 0,
            data: [{ download_url: targetMedia }],
          })
        );
        return;
      }
      if (reqPath === '/quark-mock/1/clouddrive/file/v2/play') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 200,
            code: 0,
            data: {
              video_list: [
                {
                  resolution: '4k',
                  accessable: true,
                  video_info: {
                    url: `${fixtureOrigin}/media/quark_cloud.m3u8`,
                    codec: 'h264',
                  },
                },
              ],
            },
          })
        );
        return;
      }

      // Home recommendation index & MacCMS VOD stations (`非凡影视` & `量子资源`)
      if (reqPath === '/api/home_index') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            code: 1,
            page: 1,
            pagecount: 1,
            total: 1,
            class: [{ type_id: 2, type_name: '热播剧集' }],
            list: [
              {
                vod_id: 'home_kb_1',
                vod_name: '狂飙',
                type_id: 2,
                type_name: '热播剧集',
                vod_pic: `${fixtureOrigin}/poster.svg`,
                vod_remarks: '豆瓣 8.5',
                vod_score: '8.5',
              },
            ],
          })
        );
        return;
      }

      if (reqPath === '/api/vod_ffzy' || reqPath === '/api/vod_lzi') {
        const isFfzy = reqPath === '/api/vod_ffzy';
        const wd = params.get('wd') || '';
        const streamTarget = isFfzy
          ? `${fixtureOrigin}/media/ffzy_master.m3u8`
          : `${fixtureOrigin}/media/lzi_aes_master.m3u8`;

        const allMovies = [
          {
            vod_id: isFfzy ? 'ff_201' : 'lz_101',
            vod_name: '狂飙',
            type_id: 2,
            type_name: '国产剧',
            vod_pic: `${fixtureOrigin}/poster.svg`,
            vod_remarks: '全39集',
            vod_year: '2023',
            vod_area: '中国大陆',
            vod_play_from: isFfzy ? 'ffm3u8' : 'lzm3u8',
            vod_play_url: `第01集$${streamTarget}#第02集$${streamTarget}`,
          },
        ];
        const filtered = wd ? allMovies.filter((m) => m.vod_name.includes(wd)) : allMovies;
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            code: 1,
            page: 1,
            pagecount: 1,
            total: filtered.length,
            class: [{ type_id: 2, type_name: '国产剧' }],
            list: filtered,
          })
        );
        return;
      }

      if (reqPath === '/poster.svg') {
        res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
        res.end(
          '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="450"><rect width="300" height="450" fill="#172554"/><text x="150" y="225" fill="#38bdf8" font-size="28" text-anchor="middle">狂飙</text></svg>'
        );
        return;
      }

      if (reqPath === '/live.txt') {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(`央视频道,#genre#\nCCTV-1综合,${fixtureOrigin}/media/ffzy_master.m3u8$高清主线`);
        return;
      }

      if (reqPath === '/media/raw_1080p.mp4') {
        serveMp4WithRange(path.join(mediaDir, 'raw_1080p.mp4'));
        return;
      }
      if (reqPath === '/media/undecodable_dv7.mp4') {
        // Valid HTTP 206 Range container bytes that Chromium <video> cannot decode (triggers MEDIA_ERR_SRC_NOT_SUPPORTED / DECODE)
        const fakeBytes = Buffer.alloc(131072, 0x5a);
        const range = req.headers.range;
        if (range) {
          const m = /bytes=(\d+)-(\d*)/.exec(range);
          const start = m ? Number(m[1]) : 0;
          const end = m && m[2] ? Math.min(fakeBytes.length - 1, Number(m[2])) : fakeBytes.length - 1;
          const slice = fakeBytes.subarray(start, end + 1);
          res.writeHead(206, {
            'Content-Type': 'video/mp4',
            'Accept-Ranges': 'bytes',
            'Content-Range': `bytes ${start}-${end}/${fakeBytes.length}`,
            'Content-Length': slice.length,
          });
          res.end(slice);
          return;
        }
        res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': fakeBytes.length });
        res.end(fakeBytes);
        return;
      }
      if (reqPath === '/media/quark_cloud.m3u8') {
        const rawM3u8 = fs.readFileSync(path.join(mediaDir, 'raw_main.m3u8'), 'utf-8');
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(rawM3u8);
        return;
      }
      if (reqPath.startsWith('/media/seg_') && reqPath.endsWith('.ts')) {
        const segFile = path.join(mediaDir, path.basename(reqPath));
        if (fs.existsSync(segFile)) {
          const stat = fs.statSync(segFile);
          res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': stat.size });
          fs.createReadStream(segFile).pipe(res);
          return;
        }
      }

      // 2-level Master -> Child HLS with anti-Referer 403 & 89-byte fake PNG header prepended before MPEG-TS!
      if (reqPath === '/media/ffzy_master.m3u8') {
        if (req.headers.referer) {
          res.writeHead(403, { 'Content-Type': 'text/plain' });
          res.end('403 Forbidden: CDN blocks non-empty Referer');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(
          [
            '#EXTM3U',
            '#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=2000000,RESOLUTION=1920x1080',
            '/media/2000k/hls/mixed.m3u8',
          ].join('\n')
        );
        return;
      }

      if (reqPath === '/media/2000k/hls/mixed.m3u8') {
        if (req.headers.referer) {
          res.writeHead(403, { 'Content-Type': 'text/plain' });
          res.end('403 Forbidden: CDN blocks non-empty Referer');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(
          [
            '#EXTM3U',
            '#EXT-X-VERSION:3',
            '#EXT-X-TARGETDURATION:3',
            '#EXT-X-MEDIA-SEQUENCE:0',
            '#EXTINF:2.000000,',
            'disguised_000.png',
            '#EXTINF:2.000000,',
            'disguised_001.png',
            '#EXT-X-ENDLIST',
          ].join('\n')
        );
        return;
      }

      if (reqPath.startsWith('/media/2000k/hls/disguised_') && reqPath.endsWith('.png')) {
        if (req.headers.referer) {
          res.writeHead(403, { 'Content-Type': 'text/plain' });
          res.end('403 Forbidden: CDN blocks non-empty Referer');
          return;
        }
        const idx = reqPath.includes('000') ? '000' : '001';
        const tsFile = path.join(mediaDir, `seg_${idx}.ts`);
        if (fs.existsSync(tsFile)) {
          disguisedPngTsServed += 1;
          const fakePngHeader = Buffer.alloc(89, 0xaa);
          fakePngHeader.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
          const rawTs = fs.readFileSync(tsFile);
          const combined = Buffer.concat([fakePngHeader, rawTs]);
          res.writeHead(200, {
            'Content-Type': 'image/png',
            'Content-Length': combined.length,
          });
          res.end(combined);
          return;
        }
      }

      // 2-level AES-128 Encrypted HLS (`量子资源`)
      if (reqPath === '/media/lzi_aes_master.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(
          [
            '#EXTM3U',
            '#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=1800000,RESOLUTION=1280x720',
            '/media/aes/aes_child.m3u8',
          ].join('\n')
        );
        return;
      }
      if (reqPath === '/media/aes/aes_child.m3u8') {
        const rawChild = fs.readFileSync(path.join(mediaDir, 'aes_child.m3u8'), 'utf-8');
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(rawChild);
        return;
      }
      if (reqPath === '/media/aes/enc.key') {
        aesKeyServed += 1;
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': aesKeyBuf.length,
        });
        res.end(aesKeyBuf);
        return;
      }
      if (reqPath.startsWith('/media/aes/aes_seg_') && reqPath.endsWith('.ts')) {
        const segFile = path.join(mediaDir, path.basename(reqPath));
        if (fs.existsSync(segFile)) {
          const stat = fs.statSync(segFile);
          res.writeHead(200, {
            'Content-Type': 'video/mp2t',
            'Content-Length': stat.size,
          });
          fs.createReadStream(segFile).pipe(res);
          return;
        }
      }

      res.writeHead(404);
      res.end('Not Found');
    });

    await new Promise<void>((resolve) => {
      fixtureServer.listen(0, LOOPBACK, () => {
        const addr = fixtureServer.address();
        if (addr && typeof addr === 'object') {
          fixtureOrigin = `${PROTO}://${LOOPBACK}:${addr.port}`;
        }
        resolve();
      });
    });
  });

  test.afterAll(async () => {
    await new Promise<void>((resolve) => fixtureServer.close(() => resolve()));
    fs.rmSync(mediaDir, { recursive: true, force: true });
  });

  test('1. Home Poster -> Aggregate Search -> Site-Scoped Detail (Zero Cross-Site Mixing) + UC __puus Flush + Quark 原画 + Baidu Subfolder + Disguised/AES HLS', async () => {
    const { browser, page, pageErrors } = await launchIsolatedPage();
    try {
      ucAuthFlushCalled = 0;
      quarkRawDownloadCalled = 0;
      baiduSubfolderShareListCalledWithShareId = 0;
      disguisedPngTsServed = 0;
      aesKeyServed = 0;
      simulateShareExpiredOnSave = false;
      const observedAccelModes = new Set<string>();
      page.on('response', (resp) => {
        const accel = resp.headers()['x-tvbox-accel'];
        if (accel) observedAccelModes.add(accel);
      });

      await page.route('**/api/proxy**', async (route) => {
        const reqUrl = new URL(route.request().url());
        const target = reqUrl.searchParams.get('url') || '';
        let rewrittenTarget = '';
        if (target.includes('drive-pc.quark.cn/1/clouddrive/')) {
          const parsed = new URL(target);
          rewrittenTarget = `${fixtureOrigin}/quark-mock${parsed.pathname}${parsed.search}`;
        } else if (target.includes('pc-api.uc.cn/1/clouddrive/')) {
          const parsed = new URL(target);
          rewrittenTarget = `${fixtureOrigin}/uc-mock${parsed.pathname}${parsed.search}`;
        } else if (target.includes('uop.quark.cn/cas/ajax/')) {
          const parsed = new URL(target);
          rewrittenTarget = `${fixtureOrigin}/quark-mock${parsed.pathname}${parsed.search}`;
        } else if (target.includes('api.open.uc.cn/cas/ajax/')) {
          const parsed = new URL(target);
          rewrittenTarget = `${fixtureOrigin}/uc-cas-mock${parsed.pathname}${parsed.search}`;
        } else if (target.includes('broccoli.uc.cn/apps/ZY5qIZiK/routes/1hbcQwLhH')) {
          rewrittenTarget = `${fixtureOrigin}/uc-broccoli-mock/apps/ZY5qIZiK/routes/1hbcQwLhH`;
        } else if (target.includes('pan.baidu.com/')) {
          const parsed = new URL(target);
          rewrittenTarget = `${fixtureOrigin}/baidu-mock${parsed.pathname}${parsed.search}`;
        } else if (
          target.includes('api.aliyundrive.com/') ||
          target.includes('api.alipan.com/')
        ) {
          const parsed = new URL(target);
          rewrittenTarget = `${fixtureOrigin}/ali-mock${parsed.pathname}${parsed.search}`;
        } else if (
          target.includes('123pan.com/b/api/') ||
          target.includes('123684.com/b/api/')
        ) {
          const parsed = new URL(target);
          rewrittenTarget = `${fixtureOrigin}/pan123-mock${parsed.pathname}${parsed.search}`;
        } else if (
          target.includes('/api/search') &&
          (target.includes('252035.xyz') ||
            target.includes('107.173.211.148') ||
            target.includes('panso'))
        ) {
          rewrittenTarget = `${fixtureOrigin}/pansou-mock/api/search`;
        }

        if (rewrittenTarget) {
          reqUrl.searchParams.set('url', rewrittenTarget);
          await route.continue({ url: reqUrl.toString() });
          return;
        }
        await route.continue();
      });

      await page.goto(APP_URL);
      await expect(page.locator('vite-error-overlay')).toHaveCount(0);
      await page.getByTestId('config-url-input').fill(`${fixtureOrigin}/tv`);
      await page.getByTestId('config-submit-btn').click();
      await expect(page.getByTestId('config-modal')).toBeHidden();

      // Default site prefers `indexs: 1` (`热播推荐`)
      await expect(page.getByTestId('current-source-btn')).toContainText('热播推荐');
      await assertZeroManualJargon(page);

      // 1. Click Home poster -> MUST open Aggregate Search Page (NOT Detail)!
      await page.getByTestId('vod-poster-card').first().click();
      await expect(page.getByTestId('search-view')).toBeVisible();
      await expect(page.getByTestId('detail-view')).toHaveCount(0);
      await expect(page.getByTestId('search-input')).toHaveValue('狂飙');

      // Left sidebar MUST list `全部` + `玩偶哥哥` + `非凡影视` + `量子资源`
      const sidebar = page.getByTestId('search-site-filters');
      await expect(sidebar).toBeVisible();
      await expect
        .poll(async () => sidebar.locator('button').count(), { timeout: 15000 })
        .toBe(4);
      await assertZeroManualJargon(page);

      // 2. Click `玩偶哥哥` in left sidebar -> click its result card -> opens Site-Scoped Netdisk Detail
      await page.getByTestId('search-site-pill-mock_wogg').click();
      await page.getByTestId('search-results-grid').getByTestId('vod-poster-card').first().click();
      await expect(page.getByTestId('detail-view')).toBeVisible();
      await expect(page.getByTestId('detail-site-badge')).toHaveText('玩偶哥哥');

      // Detail page MUST ONLY show `玩偶哥哥`'s own netdisk lines (`夸父原画`/`夸父普画`/`优汐原画`/`优汐普画`/`嘟嘟`/`阿狸`/`123`), ZERO `非凡` or `量子` mixed in!
      const lineContainer = page.getByTestId('detail-play-lines');
      await expect
        .poll(async () => (await lineContainer.locator('button').allTextContents()).map((s) => s.trim()))
        .toEqual(['夸父原画', '夸父普画', '优汐原画', '优汐普画', '嘟嘟', '阿狸', '123']);

      // Verify Baidu (`嘟嘟`) subfolder share expanded all 39 episodes via `shareid` + `uk` + `BDCLND`!
      expect(baiduSubfolderShareListCalledWithShareId).toBeGreaterThanOrEqual(1);
      await lineContainer.locator('button[data-cloud-provider="baidu"]').click();
      await expect(page.getByTestId('detail-episodes-grid').locator('button')).toHaveCount(39);

      // 3. Test UC (`优汐原画`): click Ep 1 -> verify QR URL -> save `__pus` ONLY -> `/auth/pc/flush` mints `__puus` & plays 1080p!
      await lineContainer.locator('button', { hasText: '优汐原画' }).click();
      await page.getByTestId('episode-btn-0').click();
      await expect(page.getByTestId('qr-login-modal')).toBeVisible();
      const ucQrUrl = (await page.getByTestId('qr-code-image').getAttribute('data-qr-url')) || '';
      expect(ucQrUrl).toContain('su.uc.cn/1_n0ZCv?');
      expect(ucQrUrl).toContain('client_id=381');
      expect(ucQrUrl).not.toContain('/cas/login');

      await page.locator('.tv-qr-manual-box summary').click();
      await page
        .getByTestId('qr-manual-cred-input')
        .fill('__pus=uc_ticket_pus_without_puus; __puus=stale_dead_puus');
      await page.getByTestId('qr-manual-save-btn').click();
      await expect(page.getByTestId('qr-login-modal')).toBeHidden();
      await expect(page.getByTestId('tv-player-stage')).toBeVisible();

      await expect
        .poll(
          async () =>
            page.evaluate(() => {
              const v = document.querySelector('video');
              return v ? { w: v.videoWidth, t: v.currentTime } : null;
            }),
          { timeout: 20000 }
        )
        .toMatchObject({ w: 1920 });
      await expect
        .poll(async () =>
          page.evaluate(() => document.querySelector('video')?.currentTime || 0)
        )
        .toBeGreaterThan(0.25);
      expect(ucAuthFlushCalled).toBeGreaterThanOrEqual(1);
      await expect(page.getByTestId('player-error-card')).toHaveCount(0);

      // 3b. Double-clicking player buttons MUST NOT trigger requestFullscreen, while double-clicking <video> DOES!
      await page.evaluate(() => {
        (window as unknown as { __fsCount: number }).__fsCount = 0;
        HTMLElement.prototype.requestFullscreen = function () {
          (window as unknown as { __fsCount: number }).__fsCount += 1;
          return Promise.resolve();
        };
      });
      await page.mouse.move(700, 420);
      await page.getByTestId('player-lines-drawer-btn').dblclick();
      const fsAfterBtnDblClick = await page.evaluate(
        () => (window as unknown as { __fsCount: number }).__fsCount
      );
      expect(fsAfterBtnDblClick).toBe(0);
      await page.getByTestId('tv-video-element').dblclick({ position: { x: 400, y: 260 } });
      const fsAfterVideoDblClick = await page.evaluate(
        () => (window as unknown as { __fsCount: number }).__fsCount
      );
      expect(fsAfterVideoDblClick).toBe(1);

      // 4. Return to `玩偶哥哥` Detail -> switch to `夸父原画` -> login Quark -> verify raw 1080p `file/download` direct playback!
      await page.getByTestId('player-back-btn').click();
      await expect(page.getByTestId('detail-view')).toBeVisible();
      await lineContainer.locator('button', { hasText: '夸父原画' }).click();
      await page.getByTestId('episode-btn-0').click();
      await expect(page.getByTestId('qr-login-modal')).toBeVisible();
      await page.locator('.tv-qr-manual-box summary').click();
      await page.getByTestId('qr-manual-cred-input').fill('__pus=quark_pus_ok');
      await page.getByTestId('qr-manual-save-btn').click();
      await expect(page.getByTestId('tv-player-stage')).toBeVisible();

      await expect
        .poll(
          async () =>
            page.evaluate(() => {
              const v = document.querySelector('video');
              return v ? { w: v.videoWidth, h: v.videoHeight } : null;
            }),
          { timeout: 20000 }
        )
        .toEqual({ w: 1920, h: 1080 });
      expect(quarkRawDownloadCalled).toBeGreaterThanOrEqual(1);

      // 4b. Click `下一集` (Episode 2 has undecodable Dolby Vision raw bytes) -> MUST auto-rescue to `夸父普画` Cloud HLS and play!
      await page.mouse.move(680, 420);
      await page.locator('button', { hasText: '下一集' }).click();
      await expect(page.getByTestId('player-active-line-badge')).toHaveText('夸父普画', {
        timeout: 15000,
      });
      await expect
        .poll(
          async () =>
            page.evaluate(() => {
              const v = document.querySelector('video');
              return v ? { w: v.videoWidth, ready: v.readyState >= 2, t: v.currentTime } : null;
            }),
          { timeout: 20000 }
        )
        .toMatchObject({ w: 640, ready: true });
      await expect(page.getByTestId('player-error-card')).toHaveCount(0);

      // 5. Return to `玩偶哥哥` Detail -> Back to Aggregate Search (snapshot preserved!) -> Open `非凡影视` Detail -> Play PNG-disguised HLS!
      await page.getByTestId('player-back-btn').click();
      await expect(page.getByTestId('detail-view')).toBeVisible();
      await page.getByTestId('detail-back-btn').click();
      await expect(page.getByTestId('search-view')).toBeVisible();
      await expect(page.getByTestId('search-site-filters').locator('button')).toHaveCount(4);

      await page.getByTestId('search-site-pill-local_ffzy').click();
      await page.getByTestId('search-results-grid').getByTestId('vod-poster-card').first().click();
      await expect(page.getByTestId('detail-view')).toBeVisible();
      await expect(page.getByTestId('detail-site-badge')).toHaveText('非凡影视');
      await expect(
        page.getByTestId('detail-play-lines').locator('button')
      ).toHaveText(['非凡']);

      await page.getByTestId('episode-btn-0').click();
      await expect(page.getByTestId('tv-player-stage')).toBeVisible();
      await expect
        .poll(
          async () =>
            page.evaluate(() => {
              const v = document.querySelector('video');
              return v ? { w: v.videoWidth, ready: v.readyState >= 2 } : null;
            }),
          { timeout: 20000 }
        )
        .toEqual({ w: 640, ready: true });
      await expect
        .poll(async () =>
          page.evaluate(() => document.querySelector('video')?.currentTime || 0)
        )
        .toBeGreaterThan(0.3);
      expect(disguisedPngTsServed).toBeGreaterThanOrEqual(1);

      // 6. Return to `非凡` Detail -> click `搜索其他源` -> select `量子资源` -> verify AES-128 `#EXT-X-KEY` HLS playback!
      await page.getByTestId('player-back-btn').click();
      await page.getByTestId('detail-search-other-btn').click();
      await expect(page.getByTestId('search-view')).toBeVisible();
      await page.getByTestId('search-site-pill-local_lzi').click();
      await page.getByTestId('search-results-grid').getByTestId('vod-poster-card').first().click();
      await expect(page.getByTestId('detail-site-badge')).toHaveText('量子资源');
      await expect(
        page.getByTestId('detail-play-lines').locator('button')
      ).toHaveText(['量子']);

      await page.getByTestId('episode-btn-0').click();
      await expect(page.getByTestId('tv-player-stage')).toBeVisible();
      await expect
        .poll(
          async () =>
            page.evaluate(() => {
              const v = document.querySelector('video');
              return v ? { w: v.videoWidth, ready: v.readyState >= 2 } : null;
            }),
          { timeout: 20000 }
        )
        .toEqual({ w: 640, ready: true });
      expect(aesKeyServed).toBeGreaterThanOrEqual(1);
      expect(observedAccelModes.has('parallel-32x')).toBe(true);
      expect(observedAccelModes.has('hls-prefetch-12x')).toBe(true);

      expect(pageErrors).toEqual([]);
    } finally {
      simulateShareExpiredOnSave = false;
      await browser.close().catch(() => {});
    }
  });

  test('2. Live 饭太硬实网验收：首页海报->多源聚合搜索(网盘+多采集站)->单源独立详情(零混源)->实网在线HLS播放与视觉截图审计', async () => {
    test.setTimeout(210_000);
    const { browser, page, pageErrors } = await launchIsolatedPage();
    try {
      await page.goto(APP_URL);
      await expect(page.locator('vite-error-overlay')).toHaveCount(0);

      await page.getByTestId('config-url-input').fill('http://www.饭太硬.cc/tv');
      await page.getByTestId('config-submit-btn').click();
      await expect(page.getByTestId('config-modal')).toBeHidden({ timeout: 45000 });
      await expect(page.getByTestId('vod-poster-card').first()).toBeVisible({ timeout: 45000 });
      await assertZeroManualJargon(page);

      await page.screenshot({
        path: path.join(ARTIFACTS_DIR, 'verify-v6-01-douban-home.png'),
        fullPage: false,
      });

      // 1. Click a poster on Home -> MUST enter Aggregate Search Page (NOT Detail)!
      await page.getByTestId('vod-poster-card').first().click();
      await expect(page.getByTestId('search-view')).toBeVisible();
      await expect(page.getByTestId('detail-view')).toHaveCount(0);

      // Now run a deterministic multi-site Aggregate Search for `庆余年` to verify broad coverage across netdisk + online VOD sites
      await page.getByTestId('search-input').fill('庆余年');
      await page.getByTestId('search-submit-btn').click();

      const sidebarBtns = page.getByTestId('search-site-filters').locator('button');
      // Expect `全部` + at least 6 distinct resource stations (proving far more than just 四盘 & 玩偶哥哥!)
      await expect
        .poll(async () => sidebarBtns.count(), { timeout: 45000 })
        .toBeGreaterThanOrEqual(7);

      // Let streaming workers finish gathering additional stations
      await page.waitForTimeout(3500);
      const sidebarLabels = (await sidebarBtns.allTextContents()).map((s) =>
        s.replace(/\s+/g, ' ').trim()
      );
      console.log('[LIVE 饭太硬 AGGREGATE SEARCH SIDEBAR]:', sidebarLabels);
      expect(sidebarLabels.length).toBeGreaterThanOrEqual(7);
      await assertZeroManualJargon(page);

      await page.screenshot({
        path: path.join(ARTIFACTS_DIR, 'verify-v6-02-collect-search.png'),
        fullPage: false,
      });

      // 2. Filter to a netdisk site (`玩偶` / `木偶` / `蜡笔` / `多多` / `至臻`) and verify Site-Scoped Netdisk Detail
      const netdiskSiteBtn = sidebarBtns.filter({ hasText: /玩偶|木偶|蜡笔|至臻|多多/ }).first();
      await expect(netdiskSiteBtn).toBeVisible();
      await netdiskSiteBtn.click();
      await page.getByTestId('search-results-grid').getByTestId('vod-poster-card').first().click();

      await expect(page.getByTestId('detail-view')).toBeVisible();
      await expect(page.getByTestId('detail-title')).toBeVisible({ timeout: 55000 });
      await expect(page.getByTestId('qr-login-modal')).toHaveCount(0);

      const netdiskLineBtns = page.getByTestId('detail-play-lines').locator('button');
      await expect
        .poll(async () => netdiskLineBtns.count(), { timeout: 40000 })
        .toBeGreaterThanOrEqual(1);

      const netdiskLineLabels = (await netdiskLineBtns.allTextContents()).map((s) => s.trim());
      const nonCloudLinesOnNetdisk = await page
        .getByTestId('detail-play-lines')
        .locator('button[data-cloud-provider=""]')
        .count();
      console.log('[LIVE NETDISK SCOPED DETAIL LINES]:', netdiskLineLabels);
      // Zero online MacCMS VOD lines mixed into a netdisk resource's detail page!
      expect(nonCloudLinesOnNetdisk).toBe(0);
      expect(
        netdiskLineLabels.some((l) => /原画|普画|夸父|优汐|嘟嘟|阿狸|123/.test(l))
      ).toBe(true);

      // If `嘟嘟` (Baidu) share is present for `庆余年`, verify it has real multi-episode list (> 1 ep, not fake 1-ep "正片")
      const baiduTab = page
        .getByTestId('detail-play-lines')
        .locator('button[data-cloud-provider="baidu"]')
        .first();
      if ((await baiduTab.count()) > 0) {
        await baiduTab.click();
        const baiduEpCount = await page
          .getByTestId('detail-episodes-grid')
          .locator('button')
          .count();
        console.log('[LIVE BAIDU 嘟嘟 EPISODE COUNT]:', baiduEpCount);
        expect(baiduEpCount).toBeGreaterThan(1);
      }
      await assertZeroManualJargon(page);

      await page.screenshot({
        path: path.join(ARTIFACTS_DIR, 'verify-v6-03-netdisk-scoped-detail.png'),
        fullPage: false,
      });

      // 3. Click `← 返回` to Aggregate Search -> specifically verify `厂长` (`厂长 · 不卡`) live VOD Detail & real HLS playback!
      await page.getByTestId('detail-back-btn').click();
      await expect(page.getByTestId('search-view')).toBeVisible();

      const czBtn = sidebarBtns.filter({ hasText: /厂长/ }).first();
      const hasCzInSidebar = (await czBtn.count()) > 0;
      expect(hasCzInSidebar).toBe(true);
      const vodCandidateBtns = sidebarBtns.filter({
        hasNotText: /全部|玩偶|木偶|蜡笔|至臻|多多|欧哥|讴歌|二小|虎斑|盘搜|四盘|易搜|优汐|夸父|嘟嘟|阿狸|云盘|网盘/,
      });
      const vodCandCount = await vodCandidateBtns.count();
      expect(vodCandCount).toBeGreaterThanOrEqual(3);

      let liveVodPlayed = false;
      let czSpecificallyPlayed = !hasCzInSidebar;
      const maxTries = Math.min(3, vodCandCount);
      for (let attempt = 0; attempt < maxTries && !liveVodPlayed; attempt++) {
        if (attempt === 0 && hasCzInSidebar) {
          await czBtn.click();
        } else {
          await vodCandidateBtns.nth(attempt).click();
        }
        await page
          .getByTestId('search-results-grid')
          .getByTestId('vod-poster-card')
          .first()
          .click();
        await expect(page.getByTestId('detail-view')).toBeVisible();
        await expect(page.getByTestId('detail-title')).toBeVisible({ timeout: 25000 });

        const vodLines = page.getByTestId('detail-play-lines').locator('button');
        await expect
          .poll(async () => vodLines.count(), { timeout: 20000 })
          .toBeGreaterThanOrEqual(1);
        const vodLineNames = (await vodLines.allTextContents()).map((s) => s.trim());
        const siteBadgeText = await page.getByTestId('detail-site-badge').innerText();
        console.log(`[LIVE VOD SCOPED DETAIL #${attempt + 1}]:`, siteBadgeText, vodLineNames);

        // Strictly zero cloud netdisk lines mixed into an online VOD station detail page!
        const cloudMixedCount = await page
          .getByTestId('detail-play-lines')
          .locator('button[data-cloud-provider]:not([data-cloud-provider=""])')
          .count();
        expect(cloudMixedCount).toBe(0);
        await assertZeroManualJargon(page);

        if (attempt === 0) {
          await page.screenshot({
            path: path.join(ARTIFACTS_DIR, 'verify-v6-04-vod-scoped-detail.png'),
            fullPage: false,
          });
        }

        // Click Episode 1 to test real live online HLS playback!
        await page.getByTestId('detail-episodes-grid').locator('button').first().click();
        await expect(page.getByTestId('tv-player-stage')).toBeVisible();

        try {
          await expect
            .poll(
              async () =>
                page.evaluate(() => {
                  const v = document.querySelector('video');
                  return v
                    ? { ready: v.readyState >= 2, w: v.videoWidth, t: v.currentTime }
                    : null;
                }),
              { timeout: 35000 }
            )
            .toMatchObject({ ready: true });

          await expect
            .poll(
              async () =>
                page.evaluate(() => document.querySelector('video')?.currentTime || 0),
              { timeout: 18000 }
            )
            .toBeGreaterThan(0.15);

          const liveVideoMeta = await page.evaluate(() => {
            const v = document.querySelector('video');
            return v
              ? { w: v.videoWidth, h: v.videoHeight, t: v.currentTime, dur: v.duration }
              : null;
          });
          console.log('[LIVE ONLINE HLS PLAYBACK VERIFIED]:', siteBadgeText, JSON.stringify(liveVideoMeta));
          expect(liveVideoMeta?.w).toBeGreaterThan(0);
          await expect(page.getByTestId('player-error-card')).toHaveCount(0);
          if (siteBadgeText.includes('厂长')) {
            czSpecificallyPlayed = true;
          }

          await page.evaluate(() => {
            const v = document.querySelector('video');
            if (v && Number.isFinite(v.duration) && v.duration > 180) {
              v.currentTime = 125;
            }
          });
          await page.waitForTimeout(1800);
          await page.mouse.move(680, 410);
          await page.mouse.move(720, 430);
          await expect(page.getByTestId('player-back-btn')).toBeVisible({ timeout: 5000 });

          await page.screenshot({
            path: path.join(ARTIFACTS_DIR, 'verify-v6-05-live-vod-playing.png'),
            fullPage: false,
          });
          liveVodPlayed = true;
          await page.getByTestId('player-back-btn').click();
        } catch {
          await page.mouse.move(700, 420);
          if ((await page.getByTestId('player-back-btn').count()) > 0) {
            await page.getByTestId('player-back-btn').click();
          } else {
            await page.keyboard.press('Escape');
          }
          if ((await page.getByTestId('detail-back-btn').count()) > 0) {
            await page.getByTestId('detail-back-btn').click();
          }
        }
      }

      expect(liveVodPlayed).toBe(true);
      expect(czSpecificallyPlayed).toBe(true);

      // 4. Verify live UC native App PC-login QR modal on Cloud tab
      await page.getByTestId('nav-tab-cloud').click();
      await expect(page.getByTestId('cloud-drive-view')).toBeVisible();
      await page.getByTestId('qr-login-btn-uc').click();
      await expect(page.getByTestId('qr-login-modal')).toBeVisible();
      const ucQrImg = page.getByTestId('qr-code-image');
      await expect(ucQrImg).toBeVisible({ timeout: 25000 });
      const liveUcQrText = (await ucQrImg.getAttribute('data-qr-url')) || '';
      expect(liveUcQrText).toContain('client_id=381');
      expect(liveUcQrText).not.toContain('/cas/login');
      await assertZeroManualJargon(page);

      await page.screenshot({
        path: path.join(ARTIFACTS_DIR, 'verify-v6-06-uc-qr-modal.png'),
        fullPage: false,
      });
      await page.getByTestId('qr-close-btn').click();

      expect(pageErrors).toEqual([]);
    } finally {
      await browser.close().catch(() => {});
    }
  });
});
