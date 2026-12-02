const main = document.querySelector("#main");
const dialog = document.querySelector("#dialog");
const navs = {
  family: [
    ["home", "홈"],
    ["report", "리포트"],
    ["video", "영상 알림"],
    ["settings", "전체"],
  ],
  admin: [
    ["dashboard", "현황판"],
    ["people", "담당 어르신"],
    ["visits", "방문 일정"],
    ["notes", "상담 기록"],
    ["calls", "AI 통화"],
  ],
};
const people = [
  ["park", "박OO", 84, "긴급", 52, 11, "미수신 3회", "오늘 추가"],
  ["kim", "김OO", 79, "부작용 의심", 88, 9, "어지러움 호소", "12/1"],
  ["choi", "최OO", 81, "미복약", 67, 7, "정상", "12/4"],
  ["lee", "이OO", 76, "정상", 96, 6, "정상", "12/2"],
  ["jung", "정OO", 88, "정상", 93, 12, "정상", "12/8"],
  ["han", "한OO", 73, "정상", 100, 5, "정상", "12/10"],
];
const calls = [
  ["kim", "주의", "기립 시 어지러움 · 오전 9:02"],
  ["park", "미수신 3회", "8:30 · 8:45 · 9:00 연결 안 됨"],
  ["choi", "주의", "저녁 약을 깜빡했어요 · 오전 9:20"],
  ["lee", "정상", "컨디션 좋음 · 오전 9:31"],
];
const week = [100, 67, 100, 67, 0, 0, 0];
const days = ["일", "월", "화", "수", "목", "금", "토"];
const calendar = [
  3, 3, 3, 2, 3, 3, 3, 3, 3, 0, 3, 3, 2, 3, 3, 3, 3, 3, 2, 3, 3, 3, 3, 3, 3, 3,
  2, 3, 3, 2,
];
const state = {
  period: "month",
  filter: "risk",
  callFilter: "signals",
  query: "",
  selected: "kim",
  reviewed: new Set(),
  visits: [],
  notes: [],
};
const htmlEscape = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
function load(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem("yakson-demo-" + key)) ?? fallback;
  } catch {
    return fallback;
  }
}
function save(key, value) {
  try {
    localStorage.setItem("yakson-demo-" + key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
const defaults = { relation: "딸", notify: true, time: "09:00" };
const icon = (file, size = 22) =>
  '<img src="./assets/' +
  file +
  '.svg" width="' +
  size +
  '" height="' +
  size +
  '" alt="">';
const tag = (label, tone = "") =>
  '<span class="tag ' + tone + '">' + label + "</span>";
const tone = (label) =>
  label === "정상" ? "ok" : /긴급|미수신/.test(label) ? "urgent" : "warn";
const button = (label, action, kind = "subtle") =>
  '<button type="button" class="' +
  kind +
  '" data-action="' +
  action +
  '">' +
  label +
  "</button>";
const head = (title, meta = "", actions = "") =>
  "<header><div>" +
  (meta ? '<p class="meta">' + meta + "</p>" : "") +
  "<h1>" +
  title +
  '</h1></div><div class="actions">' +
  actions +
  "</div></header>";
const card = (content) => '<section class="card">' + content + "</section>";
const toggles = (items, active, kind) =>
  '<div class="toggle" role="group" aria-label="' +
  { period: "보고서 기간", filter: "어르신 필터", callFilter: "통화 필터" }[
    kind
  ] +
  '">' +
  items
    .map(
      ([key, label]) =>
        '<button type="button" data-toggle="' +
        kind +
        '" data-key="' +
        key +
        '" aria-pressed="' +
        (key === active) +
        '">' +
        label +
        "</button>",
    )
    .join("") +
  "</div>";
function route() {
  const [group, view] = location.hash.slice(1).split("/");
  const role = group === "admin" ? "admin" : "family";
  const valid =
    navs[role].some(([key]) => key === view) ||
    (role === "family" && view === "call");
  return [role, valid ? view : navs[role][0][0]];
}
function links(role, view) {
  const v = view === "call" ? "home" : view;
  return navs[role]
    .map(([key, title], i) => {
      const asset =
        role === "family"
          ? view === "report"
            ? icon("12-imgIcon" + (i || ""))
            : icon("10-imgIcon" + (i + 3))
          : "";
      return (
        '<a class="navlink" href="#' +
        role +
        "/" +
        key +
        '" ' +
        (v === key ? 'aria-current="page"' : "") +
        ">" +
        asset +
        title +
        "</a>"
      );
    })
    .join("");
}
function render() {
  const [role, view] = route();
  document.body.classList.toggle("app-admin", role === "admin");
  document.querySelector("#sidebar").innerHTML =
    '<a class="brand" href="#' +
    role +
    '">약손케어 ' +
    (role === "admin" ? "<span>포탈</span>" : "") +
    '</a><nav class="side-links" aria-label="화면">' +
    links(role, view) +
    '</nav><div class="role"><a class="subtle" href="#' +
    (role === "family" ? "admin/dashboard" : "family/home") +
    '">' +
    (role === "family" ? "관리자 체험" : "보호자 체험") +
    "</a></div>";
  document.querySelector("#mobile-nav").innerHTML = links(role, view);
  main.innerHTML = {
    home,
    report,
    video,
    settings,
    call,
    dashboard,
    people: peoplePage,
    visits,
    notes,
    calls: callPage,
  }[view]();
}
function weekChart() {
  return (
    '<div class="bars" aria-label="월요일부터 일요일까지 복약 현황">' +
    week
      .map(
        (n, i) =>
          '<div aria-label="' +
          days[(i + 1) % 7] +
          "요일 " +
          (n ? n + "%" : "기록 없음") +
          '"><div class="bar"><i class="' +
          (n ? "" : "empty") +
          '" style="height:' +
          (n || 12) +
          '%"></i></div>' +
          days[(i + 1) % 7] +
          "</div>",
      )
      .join("") +
    "</div>"
  );
}
function home() {
  const summary = card(
    '<h2>오늘 복약</h2><strong class="big">2<span class="soft-text"> / 3회</span></strong><div class="segments">' +
      ["아침 8:34", "점심 12:50", "저녁 6:30 예정"]
        .map(
          (s, i) =>
            '<div class="segment"><div class="meter ' +
            (i < 2 ? "done" : "") +
            '"></div>' +
            s +
            "</div>",
        )
        .join("") +
      "</div>",
  );
  const alert =
    '<button class="card alert" data-action="alert"><span class="circle">' +
    icon("10-imgIcon1", 22) +
    '</span><span class="grow"><strong>일어날 때 어지럽다고 하셨어요</strong><br><small>담당 약사에게 전달했어요</small></span>' +
    icon("10-imgIcon2", 20) +
    "</button>";
  const call = card(
    '<div class="between"><h2><a href="#family/call">AI 안부 통화</a></h2><small>오늘 9:02 · 3분</small></div><p class="copy">아침 식사 잘 하셨고 약도 드셨어요. 밤에 두 번 깨셨지만 기분은 밝으셨어요.</p><div class="tags">' +
      tag("식사 양호") +
      tag("수면 보통") +
      tag("기분 좋음", "ok") +
      "</div>",
  );
  const chart = card(
    '<div class="between"><h2>이번 주</h2><strong class="green">83%</strong></div>' +
      weekChart(),
  );
  return (
    head(
      "엄마 <small>· 8분 전 확인</small>",
      "",
      '<span class="demo">예시 데이터</span><button class="icon-button" data-action="alert" aria-label="알림">' +
        icon("10-imgIcon", 24) +
        "</button>",
    ) +
    '<div class="family-grid"><div class="col">' +
    summary +
    alert +
    '</div><div class="col">' +
    call +
    chart +
    "</div></div>"
  );
}
function report() {
  const month = state.period === "month";
  const cal =
    '<div class="calendar">' +
    days.map((d) => '<span class="week-day">' + d + "</span>").join("") +
    calendar
      .map(
        (n, i) =>
          '<span class="day ' +
          (n === 3 ? "done" : n ? "partial" : "missed") +
          '" aria-label="' +
          (i + 1) +
          "일 " +
          (n === 3 ? "모두 복용" : n ? "일부 복용" : "못 드심") +
          '">' +
          (i + 1) +
          "</span>",
      )
      .join("") +
    '</div><div class="legend">' +
    tag("모두 복용", "ok") +
    tag("일부 복용") +
    tag("못 드심") +
    "</div>";
  return (
    head(
      "리포트",
      "",
      toggles(
        [
          ["week", "주간"],
          ["month", "월간"],
        ],
        state.period,
        "period",
      ),
    ) +
    '<div class="family-grid">' +
    card(
      "<h2>" +
        (month ? "11월" : "이번 주") +
        ' 복약률</h2><strong class="big">' +
        (month ? "91" : "83") +
        "%</strong>" +
        (month ? cal : weekChart()),
    ) +
    '<div class="col">' +
    card(
      '<div class="between"><h2>방문 약사 상담</h2><small>11월 18일 · 이OO 약사</small></div><p class="copy">약 목록과 최근 복약 기록을 함께 확인했어요.</p>' +
        button("상담 리포트 보기", "report", "link-button"),
    ) +
    card(
      '<div class="between"><h2>AI 통화</h2>' +
        tag("대체로 밝음", "ok") +
        "</div><p>29번 중 27번 받으심</p>",
    ) +
    "</div></div>"
  );
}
function video() {
  return (
    head("영상 알림") +
    card(
      '<h2>등록된 영상이 없어요</h2><p class="copy">가족 영상과 음성 알림은 모바일과 연결되는 단계에서 사용할 수 있어요.</p>',
    )
  );
}
function settings() {
  const prefs = { ...defaults, ...load("prefs", {}) };
  return (
    head("보호자 설정", "", '<span class="demo">예시 데이터</span>') +
    card(
      '<form id="settings-form" class="form"><h2>대표 보호자</h2><label class="field">호칭<select name="relation">' +
        ["딸", "아들", "손녀", "보호자"]
          .map(
            (n) =>
              "<option " +
              (n === prefs.relation ? "selected" : "") +
              ">" +
              n +
              "</option>",
          )
          .join("") +
        '</select></label><label class="field">안부 통화 시간<input name="time" type="time" value="' +
        htmlEscape(prefs.time) +
        '" required></label><label class="field"><span><input type="checkbox" name="notify" ' +
        (prefs.notify ? "checked" : "") +
        '> 긴급 알림 받기</span></label><p class="meta">체험 설정은 이 브라우저에 저장돼요.</p><p id="form-status" class="status" role="status"></p><button class="primary">설정 저장</button></form>',
    )
  );
}
function call() {
  return (
    head(
      icon("11-imgIcon", 24) + "AI 안부 통화".replace(/^/, " "),
      "",
      '<a class="subtle" href="#family/home">홈으로</a>',
    ) +
    '<div class="stack narrow">' +
    card(
      '<div class="between">' +
        tag("괜찮으세요", "ok") +
        '<small>11월 30일 오전 9:02 · 3분 12초</small></div><h2 class="copy">허리는 어제보다 나아졌고, 아침 약도 잘 드셨어요</h2>' +
        button(icon("11-imgIcon1", 16) + " 예시 녹음 안내", "audio"),
    ) +
    card(
      '<dl class="facts">' +
        [
          ["복약", "아침 약 드심"],
          ["식사", "죽 반 그릇"],
          ["수면", "밤에 2번 깸"],
          ["통증", "허리, 나아지는 중"],
          ["기분", "밝음"],
        ]
          .map(([k, v]) => "<div><dt>" + k + "</dt><dd>" + v + "</dd></div>")
          .join("") +
        "</dl>",
    ) +
    card(
      '<h2>대화 일부</h2><div class="speech copy"><p><strong>AI</strong> 허리 아픈 건 좀 어떠세요?</p><p><strong>어르신</strong> 어제보단 좀 나아졌어.</p></div>' +
        button("전체 대화 보기", "transcript", "link-button"),
    ) +
    button("엄마에게 전화하기", "phone", "primary") +
    "</div>"
  );
}
function person(id) {
  return people.find((p) => p[0] === id);
}
function peopleTable() {
  const rows = people.filter(
    (p) =>
      p[1].includes(state.query) &&
      (state.filter === "risk" || p[3] === state.filter),
  );
  return (
    '<div class="table-wrap" tabindex="0" aria-label="담당 어르신 표"><table><thead><tr>' +
    ["어르신", "상태", "7일 순응도", "복용 약", "최근 AI 통화", "다음 방문"]
      .map((h) => '<th scope="col">' + h + "</th>")
      .join("") +
    "</tr></thead><tbody>" +
    (rows
      .map(
        ([id, name, age, status, rate, count, last, next]) =>
          "<tr><td>" +
          button(
            name + ' <span class="muted">' + age + "</span>",
            "person:" + id,
            "link-button",
          ) +
          "</td><td>" +
          tag(status, tone(status)) +
          "</td><td><strong>" +
          rate +
          "%</strong></td><td>" +
          count +
          "종</td><td>" +
          last +
          "</td><td>" +
          next +
          "</td></tr>",
      )
      .join("") ||
      '<tr><td colspan="6">조건에 맞는 어르신이 없어요.</td></tr>') +
    "</tbody></table></div>"
  );
}
const filters = () =>
  toggles(
    [
      ["risk", "위험도순"],
      ["부작용 의심", "부작용 의심"],
      ["미복약", "미복약"],
    ],
    state.filter,
    "filter",
  );
const search = () =>
  '<form id="search-form" class="search-wrap" role="search">' +
  icon("13-imgIcon", 18) +
  '<input class="search" name="query" type="search" aria-label="이름으로 찾기" placeholder="이름으로 찾기" value="' +
  htmlEscape(state.query) +
  '"><button class="link-button">검색</button></form>';
function dashboard() {
  return (
    head(
      "오늘 살펴볼 어르신 5명",
      "11월 30일 월요일 · 예시 데이터",
      search() + button("현장 방문 모드", "visit", "primary"),
    ) +
    '<div class="stats">' +
    [
      ["담당 어르신", "32명", ""],
      ["긴급", "1", "urgent"],
      ["주의", "4", "warn"],
      ["이번 주 방문", "6건", "ok"],
    ]
      .map(([k, n, t]) =>
        card(
          '<p class="meta">' +
            k +
            '</p><strong class="kpi ' +
            (t ? "tag " + t : "") +
            '">' +
            n +
            "</strong>",
        ),
      )
      .join("") +
    '</div><div class="portal-grid">' +
    card(
      '<div class="between"><h2>담당 어르신</h2>' +
        filters() +
        "</div>" +
        peopleTable(),
    ) +
    '<aside class="stack"><section class="card"><h2>지금 확인 필요</h2><ul class="compact-list"><li><a href="#admin/calls" data-action="open:park">박OO · AI 통화 3회 미수신</a></li><li><a href="#admin/calls" data-action="open:kim">김OO · 기립 시 어지러움</a></li><li><a href="#admin/people" data-action="person:choi">최OO · 저녁 약 2회 미인증</a></li></ul></section>' +
    card(
      '<h2>이번 주 방문</h2><p class="copy">김OO · 화 10:00<br>이OO · 수 14:30</p><a href="#admin/visits">방문 일정 보기</a>',
    ) +
    "</aside></div>"
  );
}
function peoplePage() {
  return (
    head("담당 어르신", "예시 데이터", search()) +
    card(
      '<div class="between"><h2>어르신 목록</h2>' +
        filters() +
        "</div>" +
        peopleTable(),
    )
  );
}
function visits() {
  return (
    head(
      "방문 일정",
      "예시 데이터",
      button("방문 일정 잡기", "visit", "primary"),
    ) +
    card(
      '<h2>이번 주 방문</h2><ul class="compact-list"><li>김OO · 화 10:00</li><li>이OO · 수 14:30</li>' +
        state.visits.map((v) => "<li>" + htmlEscape(v) + "</li>").join("") +
        "</ul>",
    )
  );
}
function notes() {
  return (
    head(
      "상담 기록",
      "예시 데이터",
      button("체험 기록 추가", "note", "primary"),
    ) +
    card(
      '<h2>최근 기록</h2><ul class="compact-list"><li>11월 18일 · 정기 복약 상담</li>' +
        state.notes.map((v) => "<li>" + htmlEscape(v) + "</li>").join("") +
        "</ul>",
    )
  );
}
function callPage() {
  const rows = calls.filter(
    ([, s]) =>
      state.callFilter === "all" ||
      (state.callFilter === "missed" ? s.includes("미수신") : s !== "정상"),
  );
  const entry = rows.find(([id]) => id === state.selected) ?? rows[0];
  const [id, label, desc] = entry;
  const text =
    id === "kim"
      ? '<p><strong class="green">AI</strong> 어지럽거나 속 쓰린 데는 없으세요?</p><p><strong>어르신</strong> 아침에 <mark>일어날 때 핑 돌더라고</mark>. 금방 괜찮아졌어.</p><p><strong class="green">AI</strong> 밤에는 잘 주무셨어요?</p><p><strong>어르신</strong> 두 번 깼어. 화장실 가느라.</p>'
      : "<p>" + desc + "</p>";
  return (
    head(
      "AI 통화 기록",
      "오늘 통화 28건 · 미수신 2건 · 예시 데이터",
      toggles(
        [
          ["signals", "이상 징후 3"],
          ["missed", "미수신"],
          ["all", "전체"],
        ],
        state.callFilter,
        "callFilter",
      ),
    ) +
    '<div class="call-layout"><div class="col">' +
    rows
      .map(
        ([key, s, d]) =>
          '<button class="card list-button" data-action="select:' +
          key +
          '" aria-pressed="' +
          (key === id) +
          '"><span class="between"><strong>' +
          person(key)[1] +
          " <small>" +
          person(key)[2] +
          "</small></strong>" +
          tag(s, tone(s)) +
          "</span><small>" +
          d +
          "</small></button>",
      )
      .join("") +
    "</div>" +
    card(
      '<div class="between"><h2>' +
        person(id)[1] +
        " 어르신</h2>" +
        button("녹음 듣기", "audio") +
        '</div><p class="meta">' +
        desc +
        '</p><div class="tags copy">' +
        tag(label, tone(label)) +
        '</div><div class="speech"><strong>대화 기록</strong>' +
        text +
        '</div><p class="meta copy">AI 요약과 신호는 참고용이에요. 부작용 여부와 약물 조정은 약사가 판단합니다.</p><div class="actions">' +
        button("방문 일정 잡기", "visit:" + id, "primary") +
        button("보호자 공유 안내", "share") +
        '<button class="subtle" data-action="review:' +
        id +
        '" ' +
        (state.reviewed.has(id) ? "disabled" : "") +
        ">" +
        (state.reviewed.has(id) ? "검토 완료됨" : "검토 완료") +
        "</button></div>",
    ) +
    "</div>"
  );
}
function popup(title, body) {
  if (dialog.open) dialog.close();
  dialog.innerHTML =
    '<h2 id="dialog-title">' +
    title +
    "</h2>" +
    body +
    '<form method="dialog" class="actions dialog-actions"><button class="subtle">닫기</button></form>';
  dialog.showModal();
}
const messages = {
  alert: [
    "알림",
    "일어날 때 어지럽다고 하셨어요. 담당 약사에게 전달된 경우의 예시입니다.",
  ],
  report: [
    "방문 상담 리포트",
    "11월 18일 정기 상담에서는 약 목록과 최근 복약 기록을 확인했어요.",
  ],
  audio: ["녹음 안내", "이 통화는 예시 데이터예요. 연결된 녹음 파일이 없어요."],
  transcript: [
    "전체 대화",
    "AI: 허리 아픈 건 좀 어떠세요? · 어르신: 어제보단 좀 나아졌어. 밤에 자꾸 깨.",
  ],
  phone: [
    "전화 연결",
    "설치된 모바일 약손케어에서 저장한 보호자 번호로 전화 화면을 열 수 있어요.",
  ],
  share: [
    "보호자 공유",
    "이 체험 화면의 기록은 예시와 브라우저 세션에서만 사용해요.",
  ],
};
document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-action],[data-toggle]");
  if (!el) return;
  if (el.dataset.toggle) {
    state[el.dataset.toggle] = el.dataset.key;
    render();
    [...main.querySelectorAll("[data-toggle]")]
      .find(
        (b) =>
          b.dataset.toggle === el.dataset.toggle &&
          b.dataset.key === el.dataset.key,
      )
      ?.focus();
    return;
  }
  const [action, id] = el.dataset.action.split(":");
  if (messages[action]) {
    const [t, b] = messages[action];
    popup(t, "<p>" + b + "</p>");
  }
  if (action === "person") {
    e.preventDefault();
    const p = person(id);
    popup(
      p[1] + " 어르신",
      "<p>" +
        p[2] +
        "세 · " +
        tag(p[3], tone(p[3])) +
        '</p><p class="copy">7일 순응도 ' +
        p[4] +
        "% · 복용 약 " +
        p[5] +
        "종</p><p>최근 통화 " +
        p[6] +
        " · 다음 방문 " +
        p[7] +
        "</p>",
    );
  }
  if (action === "open") {
    state.selected = id;
    state.callFilter = "signals";
    if (route()[1] === "calls") render();
  }
  if (action === "select") {
    state.selected = id;
    render();
    main.querySelector('[aria-pressed="true"].list-button')?.focus();
  }
  if (action === "review") {
    state.reviewed.add(id);
    render();
  }
  if (action === "visit" || action === "note") {
    const visit = action === "visit";
    popup(
      visit ? "방문 일정 잡기" : "체험 상담 기록",
      '<form data-demo-form="' +
        action +
        '"><label class="field">어르신<select name="person">' +
        people
          .map(
            (p) =>
              "<option " +
              (id === p[0] ? "selected" : "") +
              ">" +
              p[1] +
              "</option>",
          )
          .join("") +
        '</select></label><label class="field">' +
        (visit
          ? '방문 시간<input type="datetime-local" name="value" required>'
          : '예시 상담 내용<input name="value" maxlength="80" placeholder="가상 내용만 입력해 주세요" required>') +
        '</label><button class="primary">저장</button></form>',
    );
  }
});
document.addEventListener("submit", (e) => {
  const form = e.target;
  if (
    !["settings-form", "search-form"].includes(form.id) &&
    !form.dataset.demoForm
  )
    return;
  e.preventDefault();
  const data = new FormData(form);
  if (form.id === "settings-form") {
    document.querySelector("#form-status").textContent = save("prefs", {
      relation: data.get("relation"),
      time: data.get("time"),
      notify: data.has("notify"),
    })
      ? "설정을 저장했어요."
      : "이 브라우저에 설정을 저장할 수 없어요.";
  } else if (form.id === "search-form") {
    state.query = String(data.get("query")).trim();
    render();
    main.querySelector("input[type=search]")?.focus();
  } else {
    const visit = form.dataset.demoForm === "visit";
    state[visit ? "visits" : "notes"].push(
      data.get("person") + " · " + String(data.get("value")).replace("T", " "),
    );
    dialog.close();
    location.hash = visit ? "admin/visits" : "admin/notes";
    render();
  }
});
window.addEventListener("hashchange", () => {
  render();
  main.focus({ preventScroll: true });
  window.scrollTo(0, 0);
});
render();
