/**
 * Builds a concise 2-page A4 portrait portfolio PDF optimized for job portals (e.g. Saramin).
 * Includes real UI screenshots and prominent clickable links that play the 2-minute demo video immediately.
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = resolve(root, "public/portfolio");
await mkdir(outDir, { recursive: true });

const DEMO_PLAYER_URL = "https://wms-saa-s-platform.vercel.app/portfolio/demo.html";
const DEMO_MP4_URL = "https://wms-saa-s-platform.vercel.app/portfolio/v2-demo.mp4";
const LIVE_DEMO_URL = "https://wms-saa-s-platform.vercel.app/dashboard/v2";
const GITHUB_URL = "https://github.com/jeonking80/WMS-SaaS-Platform";
const FULL_PDF_URL = "https://wms-saa-s-platform.vercel.app/portfolio/wms-lite-portfolio.pdf";

async function dataUri(relPath) {
  const buf = await readFile(resolve(root, relPath));
  return "data:image/png;base64," + buf.toString("base64");
}

const imgControl = await dataUri("docs/assets/portfolio/01-control-tower.png");
const imgStock = await dataUri("docs/assets/portfolio/08-stock-buckets.png");
const imgApproval = await dataUri("docs/assets/portfolio/09-independent-approval.png");

const html = `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8" />
  <title>전우석 — WMS Lite 포트폴리오 (2쪽 요약)</title>
  <style>
    @page { size: A4 portrait; margin: 0; }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: #e2e8f0;
      color: #0f172a;
      font-family: "Noto Sans CJK KR", "Malgun Gothic", sans-serif;
      font-size: 10.2px;
      line-height: 1.55;
      word-break: keep-all;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    a { text-decoration: none; color: inherit; }
    .page {
      width: 210mm;
      height: 297mm;
      padding: 11mm 12.5mm 11mm;
      background: #ffffff;
      position: relative;
      overflow: hidden;
      break-after: page;
    }
    .page:last-child { break-after: auto; }

    /* Header / Hero */
    .hero {
      background: linear-gradient(135deg, #0f1e36 0%, #1a3560 100%);
      color: #f8fafc;
      border-radius: 10px;
      padding: 15px 19px 14px;
      margin-bottom: 12px;
    }
    .hero-top {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 12px;
    }
    .eyebrow {
      font-size: 8.8px;
      font-weight: 700;
      letter-spacing: 0.9px;
      color: #93c5fd;
      text-transform: uppercase;
    }
    .hero h1 {
      margin: 3px 0 5px;
      font-size: 21px;
      line-height: 1.2;
      letter-spacing: -0.6px;
      color: #ffffff;
    }
    .hero .lead {
      margin: 0;
      font-size: 10.4px;
      color: #cbd5e1;
      line-height: 1.5;
    }
    .meta-box {
      text-align: right;
      font-size: 9px;
      color: #cbd5e1;
      white-space: nowrap;
      line-height: 1.7;
    }
    .meta-box strong { color: #ffffff; font-size: 10.5px; }

    /* Prominent Clickable Video & Demo CTA Strip */
    .cta-bar {
      display: grid;
      grid-template-columns: 1.55fr 1fr 0.9fr;
      gap: 8px;
      margin-top: 12px;
    }
    .cta {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      padding: 8.5px 10px;
      border-radius: 7px;
      font-size: 10px;
      font-weight: 700;
      border: 1px solid rgba(255, 255, 255, 0.24);
      background: rgba(255, 255, 255, 0.11);
      color: #ffffff;
    }
    .cta.video {
      background: #2563eb;
      border-color: #60a5fa;
      box-shadow: 0 4px 12px rgba(37, 99, 235, 0.35);
    }
    .cta small { font-weight: 500; opacity: 0.92; font-size: 8.6px; }

    /* KPI Strip */
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 8px;
      margin-bottom: 12px;
    }
    .kpi {
      background: #f8fafc;
      border: 1px solid #dbe4f0;
      border-top: 2.5px solid #2563eb;
      border-radius: 7px;
      padding: 8.5px 10px;
    }
    .kpi strong {
      display: block;
      font-size: 14.5px;
      color: #0f294a;
      line-height: 1.25;
    }
    .kpi span {
      display: block;
      font-size: 8.7px;
      color: #475569;
      margin-top: 3px;
      line-height: 1.4;
    }

    /* Section Headings */
    h2 {
      margin: 0 0 7px;
      font-size: 12px;
      color: #0f294a;
      display: flex;
      align-items: center;
      gap: 6px;
      border-bottom: 1.5px solid #e2e8f0;
      padding-bottom: 4px;
    }
    h2 .badge {
      background: #e0ecff;
      color: #1d4ed8;
      font-size: 8.2px;
      padding: 1.5px 7px;
      border-radius: 999px;
      font-weight: 700;
    }

    /* Screenshot + Problem/Solution */
    .shot-link { display: block; position: relative; }
    .shot-frame {
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      overflow: hidden;
      background: #f8fafc;
      position: relative;
    }
    .shot-frame img {
      display: block;
      width: 100%;
      height: 100%;
      object-fit: cover;
      object-position: top center;
    }
    .hero-shot { height: 96mm; margin-bottom: 5px; }
    .play-pill {
      position: absolute;
      right: 10px;
      bottom: 10px;
      background: rgba(15, 29, 52, 0.92);
      color: #ffffff;
      border: 1px solid rgba(96, 165, 250, 0.7);
      border-radius: 999px;
      padding: 5px 12px;
      font-size: 9px;
      font-weight: 700;
      box-shadow: 0 4px 14px rgba(2, 6, 23, 0.3);
    }
    .shot-caption {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 8.7px;
      color: #475569;
      margin-bottom: 11px;
    }
    .shot-caption a { color: #1d4ed8; font-weight: 700; text-decoration: underline; }

    /* Table */
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 9.2px;
      margin-bottom: 11px;
    }
    th, td {
      border-bottom: 1px solid #e2e8f0;
      padding: 5.5px 8px;
      text-align: left;
      vertical-align: top;
      line-height: 1.46;
    }
    th {
      background: #eff4fb;
      color: #1e3a5f;
      font-weight: 700;
    }
    td.prob { width: 31%; font-weight: 600; color: #1e293b; }

    /* Tech stack pills */
    .stack-grid {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 7px;
    }
    .stack-card {
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 7px;
      padding: 7px 10px;
      font-size: 9px;
      line-height: 1.45;
    }
    .stack-card b { color: #1d4ed8; margin-right: 5px; }

    /* Page 2 Layout */
    .page-header-2 {
      display: flex;
      justify-content: space-between;
      align-items: center;
      border-bottom: 2px solid #0f294a;
      padding-bottom: 7px;
      margin-bottom: 12px;
    }
    .page-header-2 h1 {
      margin: 0;
      font-size: 15.5px;
      color: #0f294a;
      letter-spacing: -0.3px;
    }
    .page-header-2 a {
      background: #2563eb;
      color: #ffffff;
      font-size: 9px;
      font-weight: 700;
      padding: 6px 12px;
      border-radius: 999px;
    }

    .arch-grid {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 8.5px;
      margin-bottom: 13px;
    }
    .arch-card {
      background: #f8fafc;
      border: 1px solid #dbe4f0;
      border-left: 3.5px solid #2563eb;
      border-radius: 7px;
      padding: 9px 11px;
    }
    .arch-card h3 {
      margin: 0 0 4px;
      font-size: 10.4px;
      color: #0f294a;
    }
    .arch-card p {
      margin: 0;
      font-size: 9px;
      color: #334155;
      line-height: 1.52;
    }
    .code-inline {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 8.4px;
      background: #e2e8f0;
      color: #0f172a;
      padding: 0.5px 4px;
      border-radius: 3px;
    }

    .two-shots {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 9px;
      margin-bottom: 13px;
    }
    .two-shots .shot-frame { height: 61mm; }
    .two-shots .shot-frame img { object-position: left top; }
    .two-shots figcaption {
      font-size: 8.5px;
      color: #475569;
      margin-top: 4px;
      line-height: 1.4;
    }
    .two-shots figure { margin: 0; }

    .decision-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 9px;
      margin-bottom: 13px;
    }
    .decision {
      background: #fafcff;
      border: 1px solid #d5e2f2;
      border-top: 3px solid #0f294a;
      border-radius: 7px;
      padding: 9px 11px;
    }
    .decision .kicker {
      font-size: 8.2px;
      font-weight: 700;
      color: #2563eb;
    }
    .decision h3 {
      margin: 3px 0 5px;
      font-size: 10.5px;
      color: #0f172a;
    }
    .decision p {
      margin: 0 0 4px;
      font-size: 8.9px;
      color: #334155;
      line-height: 1.5;
    }
    .decision p:last-child { margin-bottom: 0; }

    .verify-box {
      display: grid;
      grid-template-columns: 1.1fr 1fr;
      gap: 9px;
      margin-bottom: 13px;
    }
    .verify-card {
      background: #f8fafc;
      border: 1px solid #dbe4f0;
      border-radius: 7px;
      padding: 9px 11px;
      font-size: 8.9px;
      line-height: 1.52;
      color: #334155;
    }
    .verify-card.tradeoff {
      background: #fff8ed;
      border-color: #f3d5a5;
    }
    .verify-card h3 {
      margin: 0 0 4.5px;
      font-size: 10px;
      color: #0f294a;
    }
    .verify-card ul {
      margin: 0;
      padding-left: 14px;
    }
    .verify-card li { margin-bottom: 3px; }

    .video-banner {
      background: linear-gradient(135deg, #102442 0%, #1d4ed8 100%);
      color: #ffffff;
      border-radius: 9px;
      padding: 11px 14px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }
    .video-banner strong { display: block; font-size: 11px; }
    .video-banner span { display: block; font-size: 8.6px; color: #dbeafe; margin-top: 2.5px; }
    .video-links {
      display: flex;
      gap: 6px;
      flex-shrink: 0;
    }
    .video-links a {
      background: #ffffff;
      color: #102442;
      font-size: 8.9px;
      font-weight: 800;
      padding: 7px 11px;
      border-radius: 6px;
      white-space: nowrap;
    }
    .video-links a.alt {
      background: rgba(255, 255, 255, 0.16);
      color: #ffffff;
      border: 1px solid rgba(255, 255, 255, 0.38);
      font-weight: 700;
    }

    footer {
      position: absolute;
      left: 12.5mm;
      right: 12.5mm;
      bottom: 6.5mm;
      border-top: 1px solid #e2e8f0;
      padding-top: 4.5px;
      display: flex;
      justify-content: space-between;
      font-size: 8.2px;
      color: #64748b;
    }
    footer a { color: #2563eb; }
  </style>
</head>
<body>
  <!-- ======================== PAGE 1 ======================== -->
  <section class="page" data-page="1">
    <div class="hero">
      <div class="hero-top">
        <div>
          <div class="eyebrow">PORTFOLIO SUMMARY · MULTI-TENANT SAAS WMS</div>
          <h1>WMS Lite — 창고 운영 관제 SaaS</h1>
          <p class="lead">입고·검수·적치부터 출고·포장·출하·불변 원장·읽기 전용 AI 도우미까지.<br/>실물 정합성과 멀티테넌트 보안을 DB·트랜잭션 수준에서 통제한 웹 기반 창고관리시스템</p>
        </div>
        <div class="meta-box">
          <strong>작성자: 전우석</strong><br/>
          1인 기획·설계·개발 (AI 협업)<br/>
          핵심 구현 2일 · 안정화·문서화 3일<br/>
          jeonking@gmail.com
        </div>
      </div>
      <div class="cta-bar">
        <a class="cta video" href="${DEMO_PLAYER_URL}">▶ 2분 시연 영상 바로 재생 <small>(클릭 시 즉시 재생)</small></a>
        <a class="cta" href="${LIVE_DEMO_URL}">🌐 공개 데모 체험 ↗</a>
        <a class="cta" href="${GITHUB_URL}">💻 GitHub 저장소 ↗</a>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi">
        <strong>FORCE RLS</strong>
        <span>PostgreSQL 17 행 수준 보안 · 제한 앱 계정(wms_app) · 마이그레이션 22개</span>
      </div>
      <div class="kpi">
        <strong>7지표 불변 원장</strong>
        <span>H = S + P + Q + B · R/A 분리 · 매 트랜잭션 자동 대사(수량 임의 보정 금지)</span>
      </div>
      <div class="kpi">
        <strong>SHA-256 멱등성</strong>
        <span>Advisory Lock + 페이로드 해시 비교 · 네트워크 재시도 중복 반영 원천 차단</span>
      </div>
      <div class="kpi">
        <strong>430+ CI 자동검증</strong>
        <span>단위 375 · 시뮬레이터 55 · Oxlint · TS 7 · 빌드 (GitHub Actions 자동화)</span>
      </div>
    </div>

    <h2>운영 관제 화면 및 2분 시연 하이라이트 <span class="badge">실제 로컬 API · PostgreSQL 촬영</span></h2>
    <a class="shot-link" href="${DEMO_PLAYER_URL}" title="2분 시연 영상 바로 재생">
      <div class="shot-frame hero-shot">
        <img src="${imgControl}" alt="WMS Lite 운영 관제 화면" />
        <span class="play-pill">▶ 클릭하여 2분 시연 영상 바로 재생</span>
      </div>
    </a>
    <div class="shot-caption">
      <span>KPI 8개 · 조치 필요 목록 · 시간대별 처리량 · 28일 출하 기반 품절 예측 · 창고 배치도 · 읽기 전용 AI 운영 도우미</span>
      <a href="${DEMO_PLAYER_URL}">▶ 10개 챕터 전체 시연 영상 재생하기 ↗</a>
    </div>

    <h2>현장 물류 문제와 시스템 해결 방식 <span class="badge">도메인 통제 중심</span></h2>
    <table>
      <thead>
        <tr>
          <th>현장 운영 문제</th>
          <th>WMS Lite 해결 설계</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td class="prob">급한 위험을 사람이 직접 찾아야 함</td>
          <td><b>운영 관제 타워</b>: 납기 초과·입고 지연·승인 대기·품절 예상 품목을 심각도 순 집계, 클릭 시 처리 화면 즉시 연결</td>
        </tr>
        <tr>
          <td class="prob">장부 재고와 실물 재고의 불일치</td>
          <td><b>7지표 불변 원장</b>: 모든 입출고·이동을 불변 원장에 기록하고 현재고·예약·피킹과 매 트랜잭션 대사(임의 덮어쓰기 차단)</td>
        </tr>
        <tr>
          <td class="prob">통신 끊김·재시도 시 중복 차감/입고</td>
          <td><b>트랜잭션 멱등 처리</b>: 요청별 <span class="code-inline">request_id</span> 잠금·SHA-256 본문 검증·결과 재반환으로 동일 명령 1회 반영 보장</td>
        </tr>
        <tr>
          <td class="prob">멀티테넌트 고객사 간 데이터 유출 위험</td>
          <td><b>PostgreSQL FORCE RLS</b>: 인증 세션 소속을 트랜잭션 컨텍스트로 주입해 DB 레벨에서 타사 데이터 완전 격리</td>
        </tr>
        <tr>
          <td class="prob">작업자 본인 실수의 자기 승인 위험</td>
          <td><b>직무 분리(SoD)</b>: 과납 인수·잔량 마감·실사 조정은 요청자·원실적자·계수자를 제외하고 다른 적격 승인권자만 확정</td>
        </tr>
        <tr>
          <td class="prob">현황 파악을 위해 여러 화면을 탐색해야 함</td>
          <td><b>읽기 전용 AI 도우미</b>: Claude Tool Use 7개 조회 도구 실행(권한 경계 준수·Rate Limit·API 키 없이 빠른 질문 폴백 지원)</td>
        </tr>
      </tbody>
    </table>

    <h2>기술 스택 및 배포 구성</h2>
    <div class="stack-grid">
      <div class="stack-card"><b>프론트·API</b>Next.js 16 (App Router), React 19, TypeScript 7, Tailwind CSS 4</div>
      <div class="stack-card"><b>DB·인증·보안</b>PostgreSQL 17, FORCE RLS, Better Auth, HTTP 보안 헤더, AI Rate Limit</div>
      <div class="stack-card"><b>AI·시뮬레이터</b>Anthropic SDK (Tool Use 7종), 독립 Node.js + SQLite 가상 데이터 시뮬레이터</div>
      <div class="stack-card"><b>품질·배포</b>Vitest, Playwright E2E, Oxlint, Prettier, GitHub Actions CI, Vercel + Neon, Docker</div>
    </div>

    <footer>
      <span>전우석 · WMS Lite 포트폴리오 (요약본) · <a href="${DEMO_PLAYER_URL}">시연 영상 바로 재생</a></span>
      <span>1 / 2</span>
    </footer>
  </section>

  <!-- ======================== PAGE 2 ======================== -->
  <section class="page" data-page="2">
    <div class="page-header-2">
      <h1>핵심 엔지니어링 설계 · 본인 의사결정 · 검증 및 트레이드오프</h1>
      <a href="${DEMO_PLAYER_URL}">▶ 2분 시연 영상 재생 ↗</a>
    </div>

    <h2>1. 핵심 아키텍처 설계 포인트 <span class="badge">코드·DB 수준 통제</span></h2>
    <div class="arch-grid">
      <div class="arch-card">
        <h3>① 트랜잭션 멱등 처리 (중복 반영 원천 차단)</h3>
        <p><span class="code-inline">pg_advisory_xact_lock(tenant_id:request_id)</span>로 동일 요청 동시 실행을 직렬화하고, 정규화 JSON의 SHA-256 해시를 비교해 키 오용(<span class="code-inline">IDEMPOTENCY_CONFLICT</span>)을 차단합니다. 재고·원장·응답을 같은 트랜잭션에서 원자적으로 <span class="code-inline">COMMIT</span>합니다.</p>
      </div>
      <div class="arch-card">
        <h3>② PostgreSQL FORCE RLS 멀티테넌트 격리</h3>
        <p><span class="code-inline">withTenant()</span>가 매 요청 트랜잭션 시작 시 서버 세션에서 확정된 <span class="code-inline">app.tenant_id</span>를 <span class="code-inline">set_config(..., true)</span>로 주입합니다. 웹 앱 계정(<span class="code-inline">wms_app</span>)은 테이블 비소유자·<span class="code-inline">NOBYPASSRLS</span> 권한으로 제한됩니다.</p>
      </div>
      <div class="arch-card">
        <h3>③ 직무 분리(SoD) & 블라인드 실사</h3>
        <p>과납 인수·실사 조정 요청 시 원실적자·요청자·계수자를 이력으로 추적해 자기 승인을 서버·UI 양쪽에서 차단합니다. 위치 실사 시작 시 해당 위치의 신규 예약·이동을 잠그고 장부 수량을 숨긴 채 실물을 입력합니다.</p>
      </div>
      <div class="arch-card">
        <h3>④ 읽기 전용 AI 도우미 & 비용·남용 방어</h3>
        <p>로그인한 회사·창고 권한이 통과된 스냅샷 위에서만 7개 조회 도구를 실행하며 변경 도구는 제공하지 않습니다. 사용자(분당)·회사(시간당) 슬라이딩 윈도우 Rate Limit과 <span class="code-inline">max_tokens</span> 상한으로 과금 폭탄을 방어합니다.</p>
      </div>
    </div>

    <div class="two-shots">
      <figure>
        <div class="shot-frame"><img src="${imgStock}" alt="재고 7지표 및 위치별 잔고 화면" /></div>
        <figcaption><b>7지표 재고 대사 화면</b> — 총실물(H)=정상(S)+피킹(P)+검수(Q)+보류(B), 가용(A)은 예약·잠금·위치 유형을 반영해 계산</figcaption>
      </figure>
      <figure>
        <div class="shot-frame"><img src="${imgApproval}" alt="과납 자기 승인 차단 화면" /></div>
        <figcaption><b>직무 분리(자기 승인 차단)</b> — 본인이 요청한 과납 건의 승인 버튼이 비활성화되며 다른 적격 승인권자만 처리 가능</figcaption>
      </figure>
    </div>

    <h2>2. 직접 발견하고 규칙을 결정한 도메인 설계 사례 <span class="badge">본인 기여 · AI 협업 구분</span></h2>
    <div class="decision-grid">
      <div class="decision">
        <div class="kicker">직접 발견 · 수정 요구</div>
        <h3>① 출고 전표의 “도착지 누락” 발견 및 주소 스냅샷 분리</h3>
        <p><b>문제 발견</b>: 초기 출고 확인 화면이 내부 창고 위치만 표시해 실제 납품 거래처와 배송지를 확인할 수 없었습니다.</p>
        <p><b>설계 판단</b>: 내부 보관 위치와 외부 도착지를 분리하고 거래처·등록 배송지 선택을 서버·화면 모두 필수화했습니다. 포장 시점의 주소를 스냅샷으로 보존해 이후 주소록 수정이 과거 출하 명세를 변조하지 않도록 설계했습니다.</p>
      </div>
      <div class="decision">
        <div class="kicker">도메인 충돌 해결 · 규칙 채택</div>
        <h3>② 예정 100개 대비 105개 과납 도착 시 실물·승인 분리</h3>
        <p><b>현장 충돌</b>: 과납 입력을 전면 차단하면 창고에 실제 도착한 초과 5개를 전산에 남길 수 없는 사각지대가 생깁니다.</p>
        <p><b>설계 판단</b>: 작업자는 도착 실물 105개를 그대로 기록하되 초과 5개는 보류(B)로 격리하고, 정상 인수 승인은 다른 책임자에게 분리했습니다. 반려해도 도착한 실물은 삭제하지 않고 물리적 존재와 가용 권한을 분리 유지합니다.</p>
      </div>
    </div>

    <h2>3. 검증 범위 · 아키텍처 트레이드오프 및 개선 계획 <span class="badge">과장 없는 엔지니어링 검증</span></h2>
    <div class="verify-box">
      <div class="verify-card">
        <h3>자동화 검증 및 코드 품질</h3>
        <ul>
          <li><b>GitHub Actions CI</b>: 매 push/PR마다 Prettier · Oxlint(0 경고) · TypeScript 7 · Vitest 단위 375건 · 독립 시뮬레이터 55건 · 프로덕션 빌드 자동 검증</li>
          <li><b>로컬 전체 검증</b>: PostgreSQL 17 통합 테스트·Playwright E2E·백업/복원(schema22) 검증 및 대형 워크플로우 엔진·UI 모듈 분리 완료</li>
          <li><b>개발 방식</b>: 기획·업무 규칙·검증 기준 수립은 본인이 주도하고, AI 코딩 도구를 활용해 구현·테스트 생산성을 극대화</li>
        </ul>
      </div>
      <div class="verify-card tradeoff">
        <h3>측정된 병목(트레이드오프) 및 다음 계획</h3>
        <ul>
          <li><b>현재 구조</b>: 창고 헤더 행에 <span class="code-inline">FOR UPDATE</span> 락을 걸고 해당 창고 상태를 전체 로드·대사해 정합성을 단순·견고하게 보장</li>
          <li><b>확인된 한계</b>: 동시 쓰기가 집중되는 혼잡 부하 시험에서는 전체 상태 읽기 비용과 잠금 대기가 병목 후보로 측정됨</li>
          <li><b>개선 계획</b>: 읽기·대사·잠금 대기 시간을 분리 계측한 뒤, 정합성 불변식을 유지하며 변경 객체 단위 조회·락 축소로 전환 후 동일 부하 재검증</li>
        </ul>
      </div>
    </div>

    <div class="video-banner">
      <div>
        <strong>▶ WMS Lite v2 전체 시연 영상 (2분 · 10개 챕터 · 자막 포함)</strong>
        <span>랜딩·원클릭 체험 로그인 → 관제·AI·품절 예측 → 입고 검수·적치 → 출고 예약·피킹·포장·출하 → 자기 승인 차단 → 원장 → RLS 격리</span>
      </div>
      <div class="video-links">
        <a href="${DEMO_PLAYER_URL}">▶ 영상 바로 재생 ↗</a>
        <a class="alt" href="${DEMO_MP4_URL}">MP4 직접 열기</a>
        <a class="alt" href="${FULL_PDF_URL}">상세 16쪽 PDF</a>
      </div>
    </div>

    <footer>
      <span>GitHub: <a href="${GITHUB_URL}">github.com/jeonking80/WMS-SaaS-Platform</a> · 공개 데모: <a href="${LIVE_DEMO_URL}">wms-saa-s-platform.vercel.app</a></span>
      <span>2 / 2</span>
    </footer>
  </section>
</body>
</html>`;

const htmlPath = resolve(outDir, "wms-lite-portfolio-2p.html");
const pdfPath = resolve(outDir, "wms-lite-portfolio-2p.pdf");
await writeFile(htmlPath, html);

const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || "/usr/bin/google-chrome",
  headless: true,
  args: ["--no-sandbox"],
});

try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 1400 } });
  await page.setContent(html, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  await page.emulateMedia({ media: "print" });

  const audit = await page.evaluate(() => {
    const pages = [...document.querySelectorAll(".page")];
    return pages.map((section, idx) => {
      const footerTop = section.querySelector("footer").getBoundingClientRect().top;
      const children = [...section.children].filter((el) => el.tagName !== "FOOTER");
      const maxBottom = Math.max(...children.map((el) => el.getBoundingClientRect().bottom));
      const imgs = [...section.querySelectorAll("img")].every((im) => im.complete && im.naturalWidth > 0);
      const links = [...section.querySelectorAll("a[href]")].map((a) => a.getAttribute("href"));
      return {
        page: idx + 1,
        overflowPx: Math.round(maxBottom - (footerTop - 4)),
        overflow: maxBottom > footerTop - 4,
        imagesOk: imgs,
        linkCount: links.length,
        hasVideoLink: links.some((href) => href.includes("demo.html") || href.includes("v2-demo.mp4")),
      };
    });
  });

  if (audit.length !== 2 || audit.some((p) => p.overflow || !p.imagesOk || !p.hasVideoLink)) {
    console.error(JSON.stringify(audit, null, 2));
    throw new Error("2-page portfolio layout or link validation failed");
  }

  await page.pdf({
    path: pdfPath,
    format: "A4",
    landscape: false,
    printBackground: true,
    preferCSSPageSize: true,
  });

  // Render preview PNGs of both pages for visual inspection
  await page.setViewportSize({ width: 794, height: 1123 });
  for (let i = 0; i < 2; i += 1) {
    await page.locator(".page").nth(i).screenshot({ path: `/tmp/saramin-page-${i + 1}.png` });
  }

  console.log(JSON.stringify({ pdf: "public/portfolio/wms-lite-portfolio-2p.pdf", audit }, null, 2));
} finally {
  await browser.close();
}
