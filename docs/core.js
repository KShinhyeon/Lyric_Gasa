"use strict";
// 승인 규칙과 GitHub 저장. PC의 access.py / sync.py와 같은 규칙이어야 한다.
const Core = (() => {
  const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const MEMBERS = "members.json", LIST = "access.json";
  // 업데이트 파일이 올라가는 저장소. 접속 키가 건드리면 안 되므로 승인 관리에는 쓰지 않는다
  const RELEASE_REPO = "KShinhyeon/Lyric_Gasa";

  function normalizeCode(text) {
    const plain = String(text).replace(/[\s-]/g, "").toUpperCase();
    if (plain.length !== 16 || [...plain].some(c => !ALPHABET.includes(c))) return null;
    return plain.match(/.{4}/g).join("-");
  }

  async function codeHash(code) {
    const bytes = new TextEncoder().encode("gasa-access:" + normalizeCode(code));
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
  }

  const approvedHashes = async data =>
    [...new Set(await Promise.all(data.members.filter(m => m.approved).map(m => codeHash(m.code))))].sort();

  // GitHub에 공개되는 내용. 이름과 메모는 들어가지 않는다.
  const listText = async data => JSON.stringify(
    { format: 1, min_version: data.min_version, approved: await approvedHashes(data) }, null, 2) + "\n";

  // 공개 목록과 이름 기록의 차이
  async function compare(data, liveText) {
    const live = liveText ? JSON.parse(liveText) : { approved: [], min_version: "" };
    const mine = await approvedHashes(data);
    const known = new Set(await Promise.all(data.members.map(m => codeHash(m.code))));
    return {
      add: mine.filter(h => !live.approved.includes(h)).length,
      remove: live.approved.filter(h => known.has(h) && !mine.includes(h)).length,
      unknown: live.approved.filter(h => !known.has(h)).length,
      minimum: (live.min_version || "") !== data.min_version,
      missing: !liveText,
    };
  }

  const toBase64 = text => btoa(String.fromCharCode(...new TextEncoder().encode(text)));
  const fromBase64 = text => new TextDecoder().decode(
    Uint8Array.from(atob(text.replace(/\s/g, "")), c => c.charCodeAt(0)));

  class GitHubError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  }

  class Store {
    constructor({ token, publicRepo, dataRepo }) {
      Object.assign(this, { token, publicRepo, dataRepo });
    }

    async request(path, options = {}) {
      const response = await fetch("https://api.github.com/repos/" + path, {
        ...options, cache: "no-store",  // 오래된 목록을 읽으면 해제가 되살아날 수 있다
        headers: { Accept: "application/vnd.github+json", Authorization: "Bearer " + this.token },
      });
      if (response.ok) return response.json();
      const reason = response.status === 401 ? "접속 키가 틀렸거나 만료되었습니다."
        : response.status === 403 ? "접속 키의 권한이 부족하거나 요청이 너무 많습니다."
        : response.status === 404 ? "저장소를 찾지 못했습니다. 이름과 접속 키 권한을 확인하세요."
        : "GitHub 오류 (" + response.status + ")";
      throw new GitHubError(response.status, reason);
    }

    // 저장하기 전에 두 저장소를 확인한다. 이름은 반드시 비공개 저장소에만.
    async verifyRepos() {
      if ([this.publicRepo, this.dataRepo].some(r => r.toLowerCase() === RELEASE_REPO.toLowerCase()))
        throw new Error("릴리즈 저장소는 승인 관리에 쓸 수 없습니다. 접속 키에도 권한을 주지 마세요.");
      const data = await this.request(this.dataRepo);
      if (data.private !== true) throw new Error("이름 기록 저장소가 비공개(Private)가 아닙니다. 연결하지 않았습니다.");
      if (this.dataRepo.toLowerCase() === this.publicRepo.toLowerCase()) throw new Error("두 저장소는 달라야 합니다.");
      await this.request(this.publicRepo);
    }

    async read(repo, file) {
      try {
        const info = await this.request(`${repo}/contents/${file}`);
        return { text: fromBase64(info.content), sha: info.sha };
      } catch (error) {
        if (error.status === 404) return { text: null, sha: null };
        throw error;
      }
    }

    write(repo, file, text, sha, message) {
      const body = { message, content: toBase64(text), ...(sha ? { sha } : {}) };
      return this.request(`${repo}/contents/${file}`, { method: "PUT", body: JSON.stringify(body) });
    }

    async retry(work) {  // 다른 기기가 동시에 저장하면 새로 읽고 다시 한다
      for (let attempt = 1; ; attempt++) {
        try { return await work(); } catch (error) {
          if (attempt >= 4 || (error.status !== 409 && error.status !== 422)) throw error;
        }
      }
    }

    static parseMembers(text) {
      const data = JSON.parse(text);
      if (!data || !Array.isArray(data.members) ||
          data.members.some(m => !normalizeCode(m.code) || typeof m.approved !== "boolean"))
        throw new Error("이름 기록(members.json)의 형식이 올바르지 않습니다.");
      return { members: data.members, min_version: data.min_version || "" };
    }

    async loadMembers() {
      const { text } = await this.read(this.dataRepo, MEMBERS);
      return text === null ? { members: [], min_version: "" } : Store.parseMembers(text);
    }

    // change(data)는 방금 읽은 최신 기록을 고친다
    update(change) {
      return this.retry(async () => {
        const { text, sha } = await this.read(this.dataRepo, MEMBERS);
        const data = text === null ? { members: [], min_version: "" } : Store.parseMembers(text);
        change(data);
        await this.write(this.dataRepo, MEMBERS, JSON.stringify(data, null, 2) + "\n", sha, "기록 갱신");
        return data;
      });
    }

    liveList() { return this.read(this.publicRepo, LIST); }

    publish() {
      return this.retry(async () => {
        // 순서가 중요하다: 공개 목록의 버전을 먼저, 이름 기록을 나중에 읽어야 옛 기록으로 덮어쓰지 않는다
        const { sha, text: before } = await this.liveList();
        const { text } = await this.read(this.dataRepo, MEMBERS);
        if (text === null) throw new Error("이름 기록이 없어서 승인 목록을 바꾸지 않았습니다.");
        const next = await listText(Store.parseMembers(text));
        if (next !== before) await this.write(this.publicRepo, LIST, next, sha, "승인 목록 갱신");
      });
    }
  }

  // ---- 기록 변경 (등록 코드로 찾는다) ----
  const today = () => new Date().toLocaleDateString("sv-SE");
  const ops = {
    add: (name, memo, code) => data => {
      const found = data.members.find(m => m.code === code);
      if (found) throw new Error(`이미 등록된 코드입니다. (${found.name})`);
      data.members.push({ name, memo, code, approved: true, changed: today() });
    },
    edit: (code, name, memo) => data => {
      const member = data.members.find(m => m.code === code);
      if (!member) throw new Error("기록에서 찾지 못했습니다. 새로고침하세요.");
      Object.assign(member, { name, memo });
    },
    approve: (codes, approved) => data => {
      const found = data.members.filter(m => codes.includes(m.code));
      if (found.length !== codes.length) throw new Error("기록에서 찾지 못했습니다. 새로고침하세요.");
      found.forEach(m => Object.assign(m, { approved, changed: today() }));
    },
    minimum: value => data => { data.min_version = value; },
  };

  return { normalizeCode, codeHash, listText, compare, Store, ops };
})();
