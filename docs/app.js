"use strict";
(() => {
  const $ = id => document.getElementById(id);
  const KEY = "gasa-admin-settings";
  let store = null, data = { members: [], min_version: "" }, editing = null, busy = false;

  function say(text, kind = "info") {
    const box = $("message");
    box.textContent = text || "";
    box.className = kind;
    box.hidden = !text;
    if (text) box.scrollIntoView({ block: "nearest" });
  }

  function show(connected) {
    $("setup").hidden = connected;
    $("main").hidden = !connected;
    $("refresh").hidden = !connected;
  }

  // 한 번에 한 작업만. 처리 중에는 버튼을 막는다
  async function run(label, work) {
    if (busy) return;
    busy = true;
    document.body.classList.add("busy");
    say(label);
    try {
      await work();
    } catch (error) {
      say(error instanceof TypeError ? "인터넷 연결을 확인하세요." : error.message, "error");
    } finally {
      busy = false;
      document.body.classList.remove("busy");
    }
  }

  async function checkSync() {
    const live = await store.liveList();
    const diff = await Core.compare(data, live.text);
    const parts = [];
    if (diff.add) parts.push(`승인 ${diff.add}건`);
    if (diff.remove) parts.push(`해제 ${diff.remove}건`);
    if (diff.minimum && !diff.missing) parts.push("필수 버전");
    if (diff.unknown) parts.push(`기록에 없는 승인 ${diff.unknown}건`);
    const clean = !parts.length && !(diff.missing && data.members.length);
    $("sync").className = "card " + (clean ? "ok" : "warn");
    $("syncText").textContent = clean ? "✓ 승인 목록에 반영되어 있습니다"
      : "⚠ 아직 반영 안 됨: " + (parts.join(", ") || "승인 목록 없음");
    $("publish").hidden = clean;
    return diff;
  }

  async function reload() {
    data = await store.loadMembers();
    render();
    $("minimum").value = data.min_version;
    await checkSync();
  }

  async function publishSafely() {
    const diff = await Core.compare(data, (await store.liveList()).text);
    if (diff.unknown && !confirm(`공개 목록에 이 기록에 없는 승인이 ${diff.unknown}건 있습니다.\n` +
        "반영하면 해제됩니다. 계속할까요?")) return false;
    await store.publish();
    return true;
  }

  // 기록 저장 → 공개 목록 반영
  async function change(operation, done) {
    data = await store.update(operation);
    render();
    try {
      if (!await publishSafely()) {
        await checkSync();
        say("기록은 저장했지만 승인 목록에는 반영하지 않았습니다.", "error");
        return;
      }
    } catch (error) {
      $("sync").className = "card warn";
      $("syncText").textContent = "⚠ 반영 실패 — '지금 반영'을 눌러 주세요";
      $("publish").hidden = false;
      throw new Error("기록은 저장했지만 반영하지 못했습니다. 아직 적용 전입니다. " + error.message);
    }
    await checkSync();
    say(done + " 컴퓨터에는 몇 분 뒤 적용됩니다.", "success");
  }

  function resetForm() {
    editing = null;
    ["name", "memo", "code"].forEach(id => { $(id).value = ""; });
    $("code").disabled = false;
    $("formTitle").textContent = "새 컴퓨터 승인";
    $("save").textContent = "승인하기";
    $("cancel").hidden = true;
  }

  function startEdit(member) {
    editing = member.code;
    $("name").value = member.name;
    $("memo").value = member.memo;
    $("code").value = member.code;
    $("code").disabled = true;
    $("formTitle").textContent = "이름·메모 수정";
    $("save").textContent = "수정 저장";
    $("cancel").hidden = false;
    $("formTitle").scrollIntoView({ behavior: "smooth" });
  }

  function toggle(member) {
    const approve = !member.approved;
    let codes = [member.code];
    if (!confirm(`${member.name} (${member.memo || member.code.slice(0, 4)})\n\n` +
        (approve ? "다시 승인할까요?" : "사용을 해제할까요?"))) return;
    if (!approve) {
      const others = data.members.filter(m => m.approved && m.name === member.name && m.code !== member.code);
      if (others.length && confirm(`같은 이름의 승인된 컴퓨터가 ${others.length}대 더 있습니다.\n` +
          others.map(m => "· " + (m.memo || m.code)).join("\n") +
          "\n\n모두 해제할까요?\n(취소를 누르면 선택한 1대만 해제)"))
        codes = codes.concat(others.map(m => m.code));
    }
    run("저장 중...", () => change(Core.ops.approve(codes, approve),
      `${codes.length}대 ${approve ? "승인" : "해제"}했습니다.`));
  }

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;  // 글자로만 넣는다
    return node;
  }

  function render() {
    const query = $("search").value.trim().toLowerCase();
    const items = data.members.filter(m => (m.name + " " + m.memo).toLowerCase().includes(query))
      .sort((a, b) => b.approved - a.approved || a.name.localeCompare(b.name, "ko"));
    const total = data.members.filter(m => m.approved).length;
    $("count").textContent = `승인 ${total}대 · 해제 ${data.members.length - total}대`;
    $("list").replaceChildren(...items.map(member => {
      const card = element("li", "card" + (member.approved ? "" : " off"));
      const head = element("div", "row");
      head.append(element("strong", "", member.name),
        element("span", "state", member.approved ? "● 승인" : "× 해제"));
      const actions = element("div", "row");
      const edit = element("button", "small", "수정");
      edit.onclick = () => startEdit(member);
      const flip = element("button", "small " + (member.approved ? "danger" : "primary"),
        member.approved ? "해제" : "다시 승인");
      flip.onclick = () => toggle(member);
      actions.append(edit, flip);
      card.append(head, element("p", "", member.memo), element("p", "hint", `${member.code} · ${member.changed}`), actions);
      return card;
    }));
  }

  async function connect(settings) {
    const candidate = new Core.Store(settings);
    await candidate.verifyRepos();
    store = candidate;
    await reload();
    show(true);
  }

  $("connect").onclick = () => run("연결 중...", async () => {
    const settings = { token: $("token").value.trim(), publicRepo: $("publicRepo").value.trim(),
      dataRepo: $("dataRepo").value.trim() };
    const repo = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
    if (!settings.token) throw new Error("접속 키를 입력하세요.");
    if (!repo.test(settings.publicRepo) || !repo.test(settings.dataRepo))
      throw new Error("저장소는 아이디/저장소이름 형식으로 입력하세요.");
    await connect(settings);
    localStorage.setItem(KEY, JSON.stringify(settings));
    $("token").value = "";
    say("연결했습니다.", "success");
  });

  $("save").onclick = () => {
    const name = $("name").value.trim(), memo = $("memo").value.trim();
    const code = Core.normalizeCode($("code").value);
    if (!name) return say("이름을 입력하세요.", "error");
    if (!code) return say("등록 코드가 올바르지 않습니다. XXXX-XXXX-XXXX-XXXX 형태입니다.", "error");
    run("저장 중...", async () => {
      if (editing) {
        data = await store.update(Core.ops.edit(editing, name, memo));
        render();
        say("수정했습니다.", "success");
      } else {
        await change(Core.ops.add(name, memo, code), `${name} 승인했습니다.`);
      }
      resetForm();
    });
  };

  $("saveMinimum").onclick = () => {
    const value = $("minimum").value.trim().replace(/^v/i, "");
    if (value && !/^\d+\.\d+(\.\d+)?$/.test(value)) return say("1.0.3 처럼 입력하세요.", "error");
    if (value && !confirm(`v${value}보다 낮은 버전은 잠깁니다.\n해당 릴리즈를 먼저 올렸나요?`)) return;
    run("저장 중...", () => change(Core.ops.minimum(value), "필수 버전을 저장했습니다."));
  };

  $("publish").onclick = () => run("반영 중...", async () => {
    data = await store.loadMembers();
    render();
    const done = await publishSafely();
    await checkSync();
    say(done ? "반영했습니다. 몇 분 뒤 적용됩니다." : "반영하지 않았습니다.", done ? "success" : "info");
  });

  $("refresh").onclick = () => run("불러오는 중...", async () => { await reload(); say(""); });
  $("cancel").onclick = () => { resetForm(); say(""); };
  $("search").oninput = render;
  $("forget").onclick = () => {
    if (!confirm("이 휴대폰에서 접속 키를 지울까요?")) return;
    localStorage.removeItem(KEY);
    location.reload();
  };

  // 다시 화면으로 돌아오면 최신 기록을 읽는다
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && store && !editing) run("불러오는 중...", async () => { await reload(); say(""); });
  });

  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(KEY)); } catch { /* 다시 입력 */ }
  if (saved) {
    run("불러오는 중...", async () => {
      try { await connect(saved); say(""); } catch (error) {
        show(false);
        $("publicRepo").value = saved.publicRepo;
        $("dataRepo").value = saved.dataRepo;
        throw error;
      }
    });
  } else {
    show(false);
  }
})();
