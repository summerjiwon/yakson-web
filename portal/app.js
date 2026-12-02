const main = document.querySelector("#main");
const nav = document.querySelector("#portal-nav");
const dialog = document.querySelector("#editor");
const family = location.pathname.startsWith("/family");
const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const card = (content) =>
  '<section class="card stack">' + content + "</section>";
const btn = (label, action, value = "", kind = "subtle") =>
  '<button type="button" class="' +
  kind +
  '" data-action="' +
  action +
  '" data-value="' +
  esc(value) +
  '">' +
  label +
  "</button>";
const korea = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
const time = (iso) => (iso ? korea.format(new Date(iso)) : "기록 없음");
const header = (title, subtitle = "") =>
  '<header class="portal-header"><div><p class="meta">' +
  esc(subtitle) +
  "</p><h1>" +
  title +
  "</h1></div></header>";
const options = (values, selected) =>
  values
    .map(
      ({ id, name }) =>
        '<option value="' +
        esc(id) +
        '"' +
        (id === selected ? " selected" : "") +
        ">" +
        esc(name) +
        "</option>",
    )
    .join("");
const table = (headers, rows) =>
  '<div class="table-wrap" tabindex="0"><table><thead><tr>' +
  headers.map((h) => '<th scope="col">' + h + "</th>").join("") +
  "</tr></thead><tbody>" +
  (rows
    .map(
      (cells) =>
        "<tr>" + cells.map((v) => "<td>" + v + "</td>").join("") + "</tr>",
    )
    .join("") ||
    '<tr><td colspan="' +
      headers.length +
      '">표시할 항목이 없어요.</td></tr>') +
  "</tbody></table></div>";
const pill = (status) =>
  '<span class="tag ' +
  { 먹음: "ok", 놓침: "urgent", "기록 확인 필요": "warn" }[status] +
  '">' +
  status +
  "</span>";
let user,
  current,
  overview,
  admin,
  screen = "home",
  flash = "",
  serial = 0;
let editorSubmit, editorOrigin;

async function api(path, data) {
  const post = data !== undefined;
  const res = await fetch(
    "/api/" + path,
    post
      ? {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF": user?.csrf ?? "",
          },
          body: JSON.stringify(data),
        }
      : {},
  );
  const result = await res.json();
  if (!res.ok)
    throw Object.assign(new Error(result.error), { status: res.status });
  return result;
}

function show(content) {
  main.innerHTML =
    (flash ? '<p id="flash" role="status">' + esc(flash) + "</p>" : "") +
    content;
  flash = "";
  main.setAttribute("aria-busy", "false");
}

function login(message = "") {
  user = undefined;
  nav.innerHTML = family
    ? '<a class="navlink" href="/admin">기관용 로그인</a>'
    : '<a class="navlink" href="/family">보호자 로그인</a>';
  show(
    header(
      family ? "보호자 로그인" : "기관 담당자 로그인",
      "약손케어 로컬 검증",
    ) +
      '<section class="card login-card"><form id="login-form" method="post" class="portal-form"><label>계정 ID<input name="account" autocomplete="username" required maxlength="80"></label><label>비밀번호<input name="password" autocomplete="current-password" required type="password" maxlength="256"></label><p class="status" role="status">' +
      esc(message) +
      '</p><button class="primary">로그인</button></form></section>',
  );
}

function authNav() {
  nav.innerHTML =
    (family || user.role === "senior"
      ? ""
      : btn(user.role === "admin" ? "계정과 배정" : "현황판", "home")) +
    (!family && ["admin","worker","pharmacist"].includes(user.role) ? btn("약학정보원 검색","drug-search") : "") +
    btn("로그아웃", "logout");
}

function overviewRows(items) {
  return table(
    ["어르신", "복약 확인", "다음 방문"],
    items.map((person) => [
      btn(esc(person.name), "person", person.id, "link-button"),
      person.pending
        ? pill(person.missed ? "놓침" : "기록 확인 필요") +
          " " +
          person.pending +
          "건"
        : "확인할 항목 없음",
      time(person.next_visit),
    ]),
  );
}

function dashboard() {
  const pending = overview.people.reduce((sum, p) => sum + p.pending, 0);
  show(
    header("관리자 현황판", user.name) +
      '<div class="stats">' +
      [
        ["담당 어르신", overview.people.length],
        ["오늘 방문", overview.todayVisits],
        ["복약 확인 필요", pending],
      ]
        .map(([label, num]) =>
          card(
            "<h2>" + label + '</h2><strong class="kpi">' + num + "</strong>",
          ),
        )
        .join("") +
      "</div>" +
      card(
        '<h2>담당 어르신</h2><div class="actions portal-form"><label>이름으로 찾기<input id="search" type="search" placeholder="어르신 이름"></label>' +
          '<label>복약 상태<select id="filter"><option value="all">우선순위순</option><option value="missed">미복약</option><option value="pending">확인 필요</option></select></label></div><div id="people-results">' +
          overviewRows(overview.people) +
          "</div>",
      ),
  );
}

function accountPage() {
  const names = new Map(admin.people.map((p) => [p.id, p.name]));
  show(
    header("계정과 담당 배정", user.name) +
      card("<h2>상품 대상 1·2·3등</h2>" + table(["순위","참여자","확인한 포인트"], admin.ranking.map((p,i)=>[String(i+1),esc(p.name),esc(p.score)+"P"])) +
        "<p>담당자가 기기에서 확인한 점수예요. 동점이면 먼저 확인한 순서예요.</p>" + btn("포인트 확인 등록","verify-score")) +
      card(
        "<h2>직원 계정</h2>" +
          table(
            ["직원", "권한", "상태"],
            admin.staff.map((p) => [
              esc(p.name),
              p.role === "pharmacist" ? "담당 약사" : "담당 실무자",
              btn(p.active ? "중지" : "활성화", "account", p.id),
            ]),
          ),
      ) +
      "<br>" +
      card(
        '<div class="between"><h2>담당 배정</h2>' +
          btn("배정 추가", "assignment", "", "primary") +
          "</div>" +
          table(
            ["담당자", "어르신", "관리"],
            admin.assignments.map((p, i) => [
              esc(admin.staff.find((s) => s.id === p.worker)?.name),
              esc(names.get(p.person)),
              btn("배정 해제", "unassign", i),
            ]),
          ),
      ) +
      "<br>" +
      card(
        "<h2>최근 감사 기록</h2>" +
          table(
            ["시각", "행위자 ID", "업무", "대상 ID", "결과"],
            admin.audit.map((a) => [
              time(a.at),
              esc(a.actor),
              esc(a.action),
              esc(a.target),
              esc(a.result),
            ]),
          ),
      ),
  );
}

function personPage() {
  show(
    header(
      esc(current.person.name) + " 어르신",
      "마지막 동기화 · " + time(current.checked),
    ) +
      '<div class="col">' +
      card(
        '<div class="between"><h2>약별 복약 기록</h2>' +
          btn("확인 처리", "review") +
          "</div>" +
          table(
            ["약", "예정 시각", "상태", "기록 시각"],
            current.doses.map((d) => [
              esc(d.name),
              time(d.due),
              pill(d.status),
              time(d.taken),
            ]),
          ),
      ) +
      card(
        '<div class="between"><h2>방문 일정과 상담 기록</h2>' +
          btn("방문 등록", "visit", "", "primary") +
          "</div>" +
          (current.visits
            .map(
              (v) =>
                '<article class="stack"><h3>' +
                time(v.at) +
                " · " +
                esc(v.purpose) +
                '</h3><p class="meta">' +
                esc(v.worker_name) +
                (v.cancelled ? " · 취소됨" : "") +
                "</p>" +
                (v.body
                  ? '<p class="portal-note"><strong>내부 메모</strong><br>' +
                    esc(v.body) +
                    "</p>"
                  : "") +
                (v.cancelled
                  ? ""
                  : '<div class="actions">' +
                    btn("현장 방문", "field", v.id) +
                    btn("일정 변경", "visit", v.id) +
                    btn("일정 취소", "cancel", v.id) +
                    btn(v.body ? "상담 수정" : "상담 작성", "note", v.id) +
                    (v.body && current.guardians.length
                      ? btn("보호자 요약 공유", "share", v.id)
                      : "") +
                    "</div>") +
                "</article>",
            )
            .join("") || "<p>잡힌 방문이 없어요.</p>"),
      ) +
      btn("현황판", "home") +
      "</div>",
  );
}

async function render() {
  const task = ++serial;
  main.setAttribute("aria-busy", "true");
  main.innerHTML = "<p>불러오는 중이에요.</p>";
  try {
    user = await api("me");
    if (task !== serial) return;
    if (
      family
        ? user.role !== "guardian"
        : !["admin", "worker", "pharmacist"].includes(user.role)
    ) {
      await api("logout", {});
      return login(
        family
          ? "보호자 계정으로 로그인해 주세요."
          : "기관 담당자 계정으로 로그인해 주세요.",
      );
    }
    authNav();
    if (family) {
      const result = await api("family");
      if (task !== serial) return;
      show(
        header("공유받은 상담 요약", user.name) +
          card(
            result.shares
              .map(
                (item) =>
                  "<article><h2>" +
                  esc(item.name) +
                  ' 어르신</h2><p class="meta">' +
                  time(item.at) +
                  " · 버전 " +
                  item.version +
                  '</p><p class="portal-note">' +
                  esc(item.summary) +
                  "</p></article>",
              )
              .join("") || "<p>공유받은 요약이 없어요.</p>",
          ),
      );
    } else if (user.role === "admin") {
      admin = await api("admin");
      if (task === serial) accountPage();
    } else if (screen !== "home") {
      current = await api("people/" + encodeURIComponent(screen));
      if (task === serial) personPage();
    } else {
      overview = await api("overview");
      if (task === serial) dashboard();
    }
  } catch (error) {
    if (task !== serial) return;
    if (error.status === 401)
      login("기관 또는 보호자 계정으로 로그인해 주세요.");
    else
      show(
        header("불러올 수 없어요") +
          card(
            '<p role="alert">' +
              esc(error.message) +
              "</p>" +
              btn("다시 시도", "retry") +
              btn("처음으로", "home"),
          ),
      );
  }
}

function openEditor(title, fields, submit, label = "저장") {
  editorOrigin = document.activeElement;
  editorSubmit = submit;
  dialog.innerHTML =
    '<h2 id="editor-title">' +
    title +
    '</h2><form method="post" class="portal-form" id="edit-form">' +
    fields +
    '<p class="status" role="alert"></p><div class="actions"><button class="primary">' +
    label +
    "</button>" +
    btn("닫기", "close") +
    "</div></form>";
  dialog.showModal();
}
dialog.addEventListener("close", () => {
  if (editorOrigin?.isConnected) editorOrigin.focus();
});
const textArea = (label, name, val = "", max = 4000) =>
  "<label>" +
  label +
  '<textarea name="' +
  name +
  '" maxlength="' +
  max +
  '" required>' +
  esc(val) +
  "</textarea></label>";
const select = (label, name, values, selected) =>
  "<label>" +
  label +
  '<select name="' +
  name +
  '" required>' +
  (selected == null ? '<option value="">선택해 주세요</option>' : "") +
  options(values, selected) +
  "</select></label>";
const confirmed = (title, detail, path, data) =>
  openEditor(
    title,
    "<p>" + esc(detail) + "</p>",
    () => api(path, data),
    "확인",
  );

document.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const { action, value } = button.dataset;
  if (action === "retry") return render();
  if (action === "home" || action === "person") {
    screen = action === "home" ? "home" : value;
    await render();
    return;
  }
  if (action === "close") return dialog.close();
  if (action === "logout") {
    try {
      await api("logout", {});
    } catch (e) {
      if (e.status !== 401) {
        flash = e.message;
        return render();
      }
    }
    screen = "home";
    return login("로그아웃했어요.");
  }
  if (action === "verify-score") {
    return openEditor("참여자 포인트 확인",select("참여자","person",admin.people) + '<label>기기에서 확인한 포인트<input name="score" type="number" min="0" max="1000000" step="1" required></label>',
       (f) => api("admin/rewards",{person:f.person,score:Number(f.score)}));
  }
  if (action === "drug-search") {
    dialog.innerHTML='<h2 id="editor-title">약학정보원 의약품 검색</h2><form id="drug-search-form" class="portal-form"><label>제품명<input name="query" maxlength="80" required></label><button class="primary">검색</button></form><section id="drug-results" aria-live="polite"></section>'+btn("닫기","close");
    editorOrigin=button;
    dialog.showModal();
    const form=dialog.querySelector("#drug-search-form");
    const output=dialog.querySelector("#drug-results");
    form.onsubmit=async e=>{
      e.preventDefault();
      form.querySelector("button").disabled=true;
      try {
        const result=await api("admin/drugs",{query:new FormData(form).get("query")});
        output.innerHTML=result.state==="connected" ? table(["제품명","제공된 복약 안내"],result.items.map(item=>[esc(item.name),esc(item.guide)])) :
          result.state==="unconfigured"?"<p>제공 규격과 기관 인증 정보를 설정하면 검색할 수 있어요.</p>":"<p>약학정보원 응답을 확인할 수 없어요. 잠시 후 다시 시도해 주세요.</p>";
      } catch(error){output.textContent=error.message;} finally{form.querySelector("button").disabled=false;}
    };
    return;
  }
  if (action === "assignment") {
    return openEditor(
      "담당 배정",
      select("담당자", "worker", admin.staff) +
        select("어르신", "person", admin.people),
      (f) => api("admin/assignment", { ...f, enabled: true }),
    );
  }
  if (action === "unassign") {
    return confirmed(
      "담당 배정을 해제할까요?",
      "해제하면 해당 직원의 이후 접근이 종료돼요.",
      "admin/assignment",
      { ...admin.assignments[Number(value)], enabled: false },
    );
  }
  if (action === "account") {
    const worker = admin.staff.find((p) => p.id === value);
    return confirmed(
      "직원 계정 변경",
      worker.name + " 계정을 " + (worker.active ? "중지" : "활성화") + "해요.",
      "admin/account",
      { worker: value, active: !worker.active },
    );
  }
  if (action === "review")
    return confirmed(
      "복약 확인 처리",
      "현재까지 표시된 확인 항목을 처리 상태로 바꿔요.",
      "people/" + encodeURIComponent(screen) + "/review",
      {},
    );
  const visit = current.visits.find((v) => String(v.id) === value);
  if (action === "visit") {
    const date = visit
      ? new Date(Date.parse(visit.at) + 9 * 3600000).toISOString().slice(0, 16)
      : "";
    return openEditor(
      visit ? "방문 일정 변경" : "방문 일정 등록",
      '<label>방문 시각 (한국 시간)<input type="datetime-local" name="at" value="' +
        date +
        '" required></label>' +
        select("담당자", "worker", current.workers, visit?.worker ?? user.id) +
        textArea("방문 목적", "purpose", visit?.purpose, 200),
      (f) =>
        api("visits", {
          ...f,
          at: f.at + ":00+09:00",
          person: screen,
          id: visit?.id,
        }),
    );
  }
  if (action === "cancel")
    return confirmed(
      "방문 일정을 취소할까요?",
      time(visit.at) + " 방문 일정이에요.",
      "visits/cancel",
      { visit: visit.id },
    );
  if (action === "note")
    return openEditor(
      "내부 상담 기록",
      textArea("상담 메모", "body", visit.body),
      (f) => api("notes", { ...f, visit: visit.id }),
    );
  if (action === "share")
    return openEditor(
      "보호자 공유 확정",
      "<p>선택한 보호자에게 아래 요약을 공유해요.</p>" +
        select("대상 보호자", "guardian", current.guardians) +
        textArea("공유용 요약", "summary", "", 2000),
      (f) => api("shares", { ...f, visit: visit.id }),
      "요약 공유",
    );
  if (action === "field") {
    dialog.innerHTML =
      '<h2 id="editor-title">현장 방문 · ' +
      esc(current.person.name) +
      '</h2><div class="stack"><p>' +
      time(visit.at) +
      "</p><ul>" +
      current.doses
        .slice(0, 8)
        .map(
          (d) =>
            "<li>" +
            esc(d.name) +
            " · " +
            time(d.due) +
            " · " +
            d.status +
            "</li>",
        )
        .join("") +
      '</ul><div class="actions">' +
      btn("상담 기록", "field-note", visit.id) +
      btn("닫기", "close") +
      "</div></div>";
    editorOrigin = button;
    dialog.showModal();
  }
  if (action === "field-note") {
    dialog.close();
    openEditor(
      "내부 상담 기록",
      textArea("상담 메모", "body", visit.body),
      (f) => api("notes", { ...f, visit: visit.id }),
    );
  }
});

function filterOverview() {
  const filter = document.querySelector("#filter")?.value;
  const search = document.querySelector("#search")?.value.trim();
  document.querySelector("#people-results").innerHTML = overviewRows(
    overview.people.filter(
      (p) =>
        p.name.includes(search) &&
        (filter === "all" || (filter === "missed" ? p.missed : p.pending > 0)),
    ),
  );
}
document.addEventListener("input", (e) => {
  if (e.target.id === "search") filterOverview();
});
document.addEventListener("change", (e) => {
  if (e.target.id === "filter") filterOverview();
});
document.addEventListener("submit", async (event) => {
  const form = event.target;
  const formId = form.getAttribute("id");
  if (!["login-form", "edit-form"].includes(formId)) return;
  event.preventDefault();
  const status = form.querySelector(".status");
  const submitButton = form.querySelector('button:not([type="button"])');
  const data = Object.fromEntries(new FormData(form));
  submitButton.disabled = true;
  try {
    if (formId === "login-form") {
      await api("login", { id: data.account, password: data.password });
      try {
        await api("me");
      } catch (error) {
        if (error.status !== 401) throw error;
        status.textContent =
          "세션을 저장할 수 없어요. 일반 브라우저 탭에서 다시 열어 주세요.";
        return;
      }
    } else {
      await editorSubmit(data);
      dialog.close();
      flash = "변경을 저장했어요.";
    }
    await render();
  } catch (error) {
    if (error.status === 401 && formId !== "login-form") {
      dialog.close();
      return login("세션이 만료됐어요. 다시 로그인해 주세요.");
    }
    status.textContent = error.message;
  } finally {
    submitButton.disabled = false;
  }
});
render();
