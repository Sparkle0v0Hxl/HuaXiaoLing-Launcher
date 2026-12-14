/*
 * ES Module 版（由 _tools/build-esm.js 从原经典脚本机械转换）。
 * 改动仅限：去 use strict、顶层声明加 export、加 import、
 * 跨模块赋值改 setter 调用。其余内容（含注释与格式）逐字保持原样。
 */
import { DOCK_UPDATE_PHASES, __set_activeSophonJob, __set_editingCover, __set_editingCoverUrl, __set_editingId, __set_modalOnClose, __set_sophonJobs, __set_sophonUi, activeSophonJob, api, dom, editingCover, editingCoverUrl, editingId, fmtBytes, formatDate, gameUpdateOf, humanError, modalOnClose, setGameUpdate, setTaskState, sophonJobs, sophonUi, state, toFileUrl, updateTaskPanel } from '../app.js';
import { esc, icon } from '../services/helpers.js';
import { newsFigure } from '../services/update.js';
import { handleAction } from './actions.js';
import { navigate, render } from './chrome.js';
import { serverChannelTag } from './servers.js';
import { onState, toast } from './toasts.js';

/*
 * modals —— 第 16 批从 app.js 搬出（原 app.js 719–3409 行，2691 行逐行原样，逻辑零改动）。
 *
 * 内容（按原顺序 24 个顶层函数 + 8 个顶层声明）：
 *   · 弹窗外壳：openModal / closeModal / confirmDialog / openCloseChoiceDialog /
 *     uninstallDialog / field（表单行）
 *   · 游戏与服务器：openGameModal / openDownloadModal / openServerModal
 *   · 游戏下载：DOWNLOAD_GAME_ENGINES / DOWNLOAD_UNSUPPORTED_SITES /
 *     downloadChannelOk / defaultDownloadDir / openGameDownloadModal
 *   · Sophon 差异更新：SOPHON_STAGES / SOPHON_PHASE_STAGE / sophonStageText /
 *     sophonProgressStats / stashTaskModal / restoreTaskModal / dropStashedTaskModal /
 *     renderTaskDock / pruneSophonHistory / startNextSophonJob / openSophonModal
 *     （hiddenTaskModal / hiddenTaskModalClose / taskModalGuard 是任务坞的三个游标）
 *   · 其它：formatSize / sameRoot / openLinkModal / openNewsModal
 *
 * 顶层声明为什么安全：这 8 个名字（5 个常量表 + 3 个 let 游标）在 app.js 剩余部分
 * 零引用（只有 3989 行一句注释提到 taskModalGuard），也没有任何更早加载的文件在顶层
 * 读它们 —— 搬走后既不会让 app.js 顶层 TDZ，也不会被前面的 views 抢先求值。
 * 常量表是纯字面量，三个 let 初值都是 null，加载期无副作用。
 */

/* ------------------------------------------------------------------ */
/* modals                                                              */
/* ------------------------------------------------------------------ */

export function openModal(html, options = {}) {
  /*
   * 有硬链接 / 下载任务弹窗正在前台跑时，先把它的 DOM 收进任务坞，再装新弹窗。
   * 否则 innerHTML 一换，那个任务的界面就被冲掉了，任务条再点也挂不回来
   * （2026-11-29 报障：甲游戏硬链接时开乙游戏的面板，甲的窗口再也调不出来）。
   * taskModalGuard 是模块级 let，模块初始化前调用会处于 TDZ，这里兜住。
   */
  try {
    if (taskModalGuard) taskModalGuard();
  } catch {
    /* 任务弹窗还没就绪，直接装新弹窗 */
  }
  /*
   * 任务弹窗被收进任务坞后，body 上的 sophon-minimized 会通过
   * `body.sophon-minimized .modal-backdrop { display:none }` 连新弹窗的遮罩一起藏掉，
   * 所以这里摘掉：新弹窗照常显示，被收起来的任务不受影响（它的 DOM 已经不在页面上）。
   */
  document.body.classList.remove('sophon-minimized');
  __set_modalOnClose(options.onClose || null);
  dom.modalRoot.innerHTML = html;
  document.body.classList.add('modal-open');
  const backdrop = dom.modalRoot.querySelector('.modal-backdrop');
  const focusTarget =
    dom.modalRoot.querySelector('[autofocus]') ||
    dom.modalRoot.querySelector('input, textarea, button:not([data-close])');
  window.setTimeout(() => focusTarget && focusTarget.focus(), 60);
  if (backdrop) {
    backdrop.addEventListener('click', (event) => {
      if (event.target !== backdrop) return;
      if (options.onBackdrop) {
        /*
         * 点遮罩走的是各弹窗自己传进来的回调。回调一旦抛错，closeModal() 就执行不到，
         * 弹窗会卡在屏幕上关不掉（2026-11-17 审查在插件权限弹窗上真复现过：
         * 那边引用了不存在的 modalPlaceholder → ReferenceError → 遮罩点烂也关不掉）。
         * 回调做错事不该让用户被锁在弹窗里，所以这里兜住，然后照常关。
         */
        try {
          options.onBackdrop();
        } catch (error) {
          console.error('弹窗遮罩回调出错，仍然关闭弹窗：', error);
        }
        closeModal();
        return;
      }
      closeModal();
    });
  }
}

export function closeModal() {
  const callback = modalOnClose;
  __set_modalOnClose(null);
  /*
   * 跑着的任务弹窗被关掉（Esc / ✕ / 点遮罩都走这里）时，先把它的 DOM 收进任务坞，
   * 再走正常的清空流程 —— 否则 #modal-root 一清空，任务条就再也回不到这个界面了。
   * 守卫只对「当前就在 #modal-root 里的那个任务弹窗」生效，不误伤别的弹窗。
   */
  if (taskModalGuard) {
    const guard = taskModalGuard;
    taskModalGuard = null;
    try {
      guard();
    } catch {
      /* 守卫只是尽力保住界面，失败也照常关 */
    }
  }
  dom.modalRoot.innerHTML = '';
  document.body.classList.remove('modal-open');
  if (callback) callback(false);
  if (state.app.version && state.route) {
    render({ preserveScroll: true });
  }
}

export function confirmDialog({ title, message, confirmText = '确定', cancelText = '取消', thirdText = '', danger = false }) {
  return new Promise((resolve) => {
    openModal(
      `<div class="modal-backdrop" data-backdrop>
        <div class="modal narrow" role="alertdialog" aria-modal="true">
          <div class="modal-head">
            <div><h2>${esc(title)}</h2></div>
            <button class="modal-close" data-close title="关闭">${icon('x')}</button>
          </div>
          <div class="modal-body"><p class="confirm-copy">${esc(message)}</p></div>
          <div class="modal-foot">
            <button class="btn btn-ghost" data-close>${esc(cancelText)}</button>
            ${thirdText ? `<button class="btn btn-quiet" id="confirm-third">${esc(thirdText)}</button>` : ''}
            <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" id="confirm-yes">${esc(confirmText)}</button>
          </div>
        </div>
      </div>`,
      {
        onClose: () => resolve(false),
      }
    );
    const finish = (value) => {
      __set_modalOnClose(null);
      dom.modalRoot.innerHTML = '';
      document.body.classList.remove('modal-open');
      resolve(value);
    };
    const yes = document.querySelector('#confirm-yes');
    if (yes) yes.addEventListener('click', () => finish(true));
    const third = document.querySelector('#confirm-third');
    if (third) third.addEventListener('click', () => finish('third'));
  });
}

/**
 * 第一次点右上角 ✕ 时的询问框：收进托盘，还是退出程序。
 *
 * 勾上「以后不再询问」→ 选择由主进程写进 settings.closeAction，以后点 ✕
 * 直接照它执行、不再弹这个框；不勾就只执行这一次，下次还会问。
 * 想换一种方式去 设置 → 行为 → 关闭时收进托盘。
 * 关掉这个框（✕ / Esc / 点遮罩）＝ 取消关闭，窗口继续开着。
 */
export function openCloseChoiceDialog() {
  if (document.querySelector('#close-choice')) return;
  openModal(
    `<div class="modal-backdrop" data-backdrop>
      <div class="modal narrow" id="close-choice" role="dialog" aria-modal="true">
        <div class="modal-head">
          <div><h2>关闭窗口</h2></div>
          <button class="modal-close" data-close title="取消">${icon('x')}</button>
        </div>
        <div class="modal-body">
          <p class="confirm-copy">想怎么关掉花筱灵？</p>
          <label class="check-line">
            <input type="checkbox" id="close-choice-remember" checked />
            <span>以后不再询问，都按这次的选择执行</span>
          </label>
          <p class="setting-hint">想换一种方式：设置 → 行为 → 关闭时收进托盘。</p>
        </div>
        <div class="modal-foot">
          <button class="btn btn-ghost" id="close-choice-tray">${icon('chevron-down')}收进托盘</button>
          <button class="btn btn-danger" id="close-choice-quit">${icon('x')}退出启动器</button>
        </div>
      </div>
    </div>`,
    {
      // 没做选择就关掉：放开主进程的询问锁，下次点 ✕ 还能再问一遍
      onClose: () => api.closeAskCancel?.(),
    }
  );
  const pick = (choice) => {
    // 勾选状态要在 closeModal 之前读：那一步会把 #modal-root 清空
    const remember = document.querySelector('#close-choice-remember')?.checked !== false;
    // 先收掉弹窗再执行：收进托盘/退出之后窗口就不在了，别把弹窗留在隐藏窗口里
    closeModal();
    api.closeChoice?.(choice, remember);
  };
  document.querySelector('#close-choice-tray')?.addEventListener('click', () => pick('tray'));
  document.querySelector('#close-choice-quit')?.addEventListener('click', () => pick('quit'));
}

/**
 * 卸载前让用户在「回收站」和「永久删除」之间自己选。
 *
 * 不塞进 confirmDialog：那边只有一个「确定」，而这两条路的代价完全不同 ——
 * 一条还能捞回来，一条删了就没了。放在同一个按钮里，用户会默认点下去然后后悔。
 * 返回 'trash' / 'force' / null（取消）。
 */
export function uninstallDialog({ title, message, root, exists }) {
  return new Promise((resolve) => {
    if (!exists) {
      // 目录本来就不在了：没有删文件这回事，只剩清记录
      confirmDialog({
        title,
        message,
        confirmText: '清除记录',
        danger: true,
      }).then((ok) => resolve(ok ? 'force' : null));
      return;
    }
    openModal(
      `<div class="modal-backdrop" data-backdrop>
        <div class="modal narrow" role="alertdialog" aria-modal="true">
          <div class="modal-head">
            <div><h2>${esc(title)}</h2></div>
            <button class="modal-close" data-close title="关闭">${icon('x')}</button>
          </div>
          <div class="modal-body">
            <p class="confirm-copy">${esc(message)}</p>
            ${
              root
                ? `<p class="uninstall-path" title="${esc(root)}">${esc(root)}</p>`
                : ''
            }
            <ul class="uninstall-pick">
              <li>
                <strong>移到回收站</strong>
                <span>推荐。删错了还能从回收站拖回来。</span>
              </li>
              <li>
                <strong>永久删除</strong>
                <span>不进回收站，删完就找不回来了。回收站用不了时选这个。</span>
              </li>
            </ul>
          </div>
          <div class="modal-foot uninstall-foot">
            <button class="btn btn-ghost" data-close>取消</button>
            <button class="btn btn-danger" data-uninstall-choice="force">永久删除</button>
            <button class="btn btn-primary" data-uninstall-choice="trash">移到回收站</button>
          </div>
        </div>
      </div>`,
      { onClose: () => resolve(null) }
    );
    dom.modalRoot.querySelectorAll('[data-uninstall-choice]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const value = btn.dataset.uninstallChoice;
        __set_modalOnClose(null);
        dom.modalRoot.innerHTML = '';
        document.body.classList.remove('modal-open');
        resolve(value);
      });
    });
  });
}

export function field(label, input, hint = '', required = false) {  return `<div class="field">
    <label>${esc(label)}${required ? '<span class="req">*</span>' : ''}</label>
    ${input}
    ${hint ? `<span class="hint">${esc(hint)}</span>` : ''}
  </div>`;
}

/*
 * 渲染后端（DX11 / DX12）支持表。
 *
 * 与 electron/render-api.js 的 SUPPORT 一一对应，两边必须同步改：
 * `.tmp/test-render-api.js` 会把这份表和主进程那份逐项比对，少一款就报错。
 * 放在前端是为了让弹窗同步渲染，不必为一个下拉框再等一次 IPC。
 */
export const RENDER_API_SUPPORT = {
  genshin: { label: '原神', modes: ['default', 'dx11', 'dx12'] },
  starrail: { label: '崩坏：星穹铁道', modes: ['default', 'dx11', 'dx12'] },
  zzz: { label: '绝区零', modes: ['default', 'dx11', 'dx12'] },
  endfield: { label: '终末地', modes: ['default', 'dx11', 'dx12'] },
  neverness: { label: '异环', modes: ['default', 'dx11', 'dx12'] },
  wutheringwaves: { label: '鸣潮', modes: ['default', 'dx11', 'dx12'] },
};

export const RENDER_API_LABELS = {
  default: '跟随游戏默认',
  dx11: 'DirectX 11',
  dx12: 'DirectX 12',
};

/** 只有支持的游戏才渲染这一项；不支持就整行不出现，免得用户以为切了有用。 */
export function renderApiField(game) {
  const key = game && game.builtinKey ? String(game.builtinKey) : '';
  const entry = RENDER_API_SUPPORT[key];
  if (!entry) return '';
  const current = (game && RENDER_API_LABELS[game.renderApi] && game.renderApi) || 'default';
  const options = entry.modes
    .map(
      (mode) =>
        `<option value="${esc(mode)}" ${mode === current ? 'selected' : ''}>${esc(
          RENDER_API_LABELS[mode] || mode
        )}</option>`
    )
    .join('');
  return field(
    '渲染后端',
    `<select class="select" name="renderApi" style="width:100%">${options}</select>`,
    '通过启动参数切换 DirectX 版本，不影响游戏内的画质设置。切过去没变化就说明这款游戏的客户端不认这个开关，切回「跟随游戏默认」即可。'
  );
}

export function openGameModal(id = null) {
  __set_editingId(id || null);
  const game = id ? state.games.find((g) => g.id === id) : null;
  __set_editingCover(game ? game.cover : null);
  __set_editingCoverUrl(game ? game.coverUrl : null);
  const title = game ? '编辑游戏' : '添加游戏';
  const subtitle = game ? '修改资料不会影响游戏文件。' : '只需要一个启动程序，其他都可以以后慢慢补。';

  const cover = editingCoverUrl
    ? `<img id="cover-preview-img" src="${esc(editingCoverUrl)}" alt="封面预览" data-cover />`
    : `<div class="placeholder">${icon('image')}<span>横版封面 · 16:9</span></div>`;

  const html = `
    <div class="modal-backdrop" data-backdrop>
      <div class="modal" role="dialog" aria-modal="true">
        <form id="game-form" novalidate>
          <div class="modal-head">
            <div><h2>${title}</h2><p>${subtitle}</p></div>
            <button type="button" class="modal-close" data-close title="关闭">${icon('x')}</button>
          </div>
          <div class="modal-body">
            ${game && game.demo ? `<div class="form-note">${icon('info')}<span>这是一个示例条目。选择启动程序并保存后，它就会变成真正的游戏。</span></div>` : ''}
            <div class="form-grid">
              <div class="cover-editor">
                <div class="cover-preview" id="cover-preview">${cover}</div>
                <div class="cover-editor-actions">
                  <button type="button" class="btn btn-ghost" id="pick-cover">${icon('image')}选择封面</button>
                  ${
                    editingCover
                      ? `<button type="button" class="btn btn-quiet" id="remove-cover" title="移除封面">${icon('trash')}</button>`
                      : ''
                  }
                </div>
                <span class="hint">图片会被复制到应用数据目录，原图移动不受影响。</span>
              </div>
              <div>
                ${field(
                  '游戏名称',
                  `<input name="name" id="game-name" maxlength="80" value="${esc(game ? game.name : '')}" placeholder="例如：Aurora Drift" autofocus />`,
                  '',
                  true
                )}
                ${field('副标题', `<input name="subtitle" maxlength="80" value="${esc(game ? game.subtitle : '')}" placeholder="一句短描述，可选" />`)}
                <div class="field-row">
                  ${field('版本', `<input name="version" maxlength="32" value="${esc(game ? game.version : '')}" placeholder="1.0.0" />`)}
                  ${field('标签', `<input name="tags" maxlength="120" value="${esc(game && game.tags ? game.tags.join(', ') : '')}" placeholder="竞速, 单人" />`)}
                </div>
                ${field(
                  '启动程序',
                  `<div class="input-group">
                    <input name="target" id="game-target" value="${esc(game ? game.target : '')}" placeholder="选择 .exe / .lnk / .url，或直接填写" spellcheck="false" />
                    <button type="button" class="btn btn-ghost" id="pick-exe">${icon('folder')}浏览</button>
                  </div>`,
                  '也可以填写 steam:// 这样的协议链接。示例条目暂时留空即可。'
                )}
                ${field('启动参数', `<input name="args" maxlength="1000" value="${esc(game ? game.args : '')}" placeholder='例如：--windowed --profile "My Profile"' spellcheck="false" />`, '带空格的参数请用英文引号包起来。')}
                ${renderApiField(game)}
                ${field(
                  '工作目录',
                  `<div class="input-group">
                    <input name="workDir" id="game-workdir" value="${esc(game ? game.workDir : '')}" placeholder="默认使用启动程序所在目录" spellcheck="false" />
                    <button type="button" class="btn btn-ghost" id="pick-workdir">${icon('folder')}浏览</button>
                  </div>`,
                  '少数游戏需要从特定目录启动才能读取资源。'
                )}
                ${field('简介', `<textarea name="description" maxlength="600" placeholder="写下一点关于这个游戏的记忆或说明…">${esc(game ? game.description : '')}</textarea>`)}
                <label class="check-line">
                  <input type="checkbox" id="game-favorite" ${game && game.favorite ? 'checked' : ''} />
                  <span>加入收藏，让它在首页更靠前</span>
                </label>
                <div class="field-error" id="form-error"></div>
              </div>
            </div>
          </div>
        </form>
        <div class="modal-foot">
          ${game ? `<button type="button" class="btn btn-danger left" data-action="delete-game" data-id="${esc(game.id)}">${icon('trash')}移除</button>` : ''}
          <button type="button" class="btn btn-ghost" data-close>取消</button>
          <button type="submit" form="game-form" class="btn btn-primary" id="save-game">${game ? '保存修改' : '添加到游戏库'}</button>
        </div>
      </div>
    </div>`;
  openModal(html);

  const form = document.querySelector('#game-form');
  const error = document.querySelector('#form-error');
  const nameInput = document.querySelector('#game-name');
  const targetInput = document.querySelector('#game-target');
  const modalRemove = document.querySelector('.modal-foot [data-action="delete-game"]');
  if (modalRemove) {
    modalRemove.addEventListener(
      'click',
      (event) => {
        event.preventDefault();
        event.stopPropagation();
        handleAction('delete-game', modalRemove.dataset.id, modalRemove);
      },
      true
    );
  }

  document.querySelector('#pick-cover').addEventListener('click', async () => {
    try {
      const source = await api.pick.image();
      if (!source) return;
      const imported = await api.importCover(source);
      __set_editingCover(imported);
      __set_editingCoverUrl(toFileUrl(imported));
      const preview = document.querySelector('#cover-preview');
      preview.innerHTML = `<img id="cover-preview-img" src="${esc(editingCoverUrl)}" alt="封面预览" data-cover />`;
      const remove = document.querySelector('#remove-cover');
      if (!remove) {
        const actions = document.querySelector('.cover-editor-actions');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn btn-quiet';
        button.id = 'remove-cover';
        button.title = '移除封面';
        button.innerHTML = icon('trash');
        actions.appendChild(button);
        button.addEventListener('click', removeCover);
      }
    } catch (err) {
      toast(humanError(err), 'error');
    }
  });

  function removeCover() {
    __set_editingCover(null);
    __set_editingCoverUrl(null);
    document.querySelector('#cover-preview').innerHTML = `<div class="placeholder">${icon('image')}<span>横版封面 · 16:9</span></div>`;
    const button = document.querySelector('#remove-cover');
    if (button) button.remove();
  }

  const removeButton = document.querySelector('#remove-cover');
  if (removeButton) removeButton.addEventListener('click', removeCover);

  document.querySelector('#pick-exe').addEventListener('click', async () => {
    const target = await api.pick.executable();
    if (!target) return;
    targetInput.value = target;
    if (!nameInput.value.trim()) {
      nameInput.value = target.split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
    }
    const dirInput = document.querySelector('#game-workdir');
    if (dirInput && !dirInput.value.trim()) {
      dirInput.placeholder = target.replace(/[\\/][^\\/]+$/, '');
    }
  });

  document.querySelector('#pick-workdir').addEventListener('click', async () => {
    const dir = await api.pick.directory();
    if (dir) document.querySelector('#game-workdir').value = dir;
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const payload = {
      name: String(data.get('name') || '').trim(),
      subtitle: String(data.get('subtitle') || '').trim(),
      version: String(data.get('version') || '').trim(),
      tags: String(data.get('tags') || '')
        .split(/[,，]/)
        .map((tag) => tag.trim())
        .filter(Boolean)
        .slice(0, 5),
      target: String(data.get('target') || '').trim(),
      args: String(data.get('args') || '').trim(),
      // 渲染后端：只有支持的游戏才渲染这个下拉，取不到就落回「跟随默认」
      renderApi: String(data.get('renderApi') || 'default'),
      workDir: String(data.get('workDir') || '').trim(),
      description: String(data.get('description') || '').trim(),
      cover: editingCover || '',
      accent: game ? game.accent : '#f08ba6',
      favorite: document.querySelector('#game-favorite').checked,
    };
    if (!payload.name) {
      error.textContent = '请先给它起一个名字。';
      nameInput.focus();
      return;
    }
    error.textContent = '';
    const save = document.querySelector('#save-game');
    save.disabled = true;
    save.textContent = '保存中…';
    try {
      if (editingId) {
        const result = await api.games.update(editingId, payload);
        if (result && (result.redirected || result.switched)) {
          toast('已识别客户端真实渠道并自动切换', 'success');
          if (result.warning) setTimeout(() => toast(result.warning, 'info'), 400);
        } else {
          toast('游戏资料已更新', 'success');
        }
      } else {
        await api.games.add(payload);
        toast('已添加到游戏库', 'success');
      }
      closeModal();
    } catch (err) {
      error.textContent = humanError(err);
      save.disabled = false;
      save.textContent = game ? '保存修改' : '添加到游戏库';
    }
  });
}

export function openDownloadModal() {
  const dir = state.settings.downloadDir || '';
  const html = `
    <div class="modal-backdrop" data-backdrop>
      <div class="modal narrow" role="dialog" aria-modal="true">
        <form id="download-form" novalidate>
          <div class="modal-head">
            <div><h2>新建下载</h2><p>支持 http / https 直链，暂停后可断点续传。</p></div>
            <button type="button" class="modal-close" data-close title="关闭">${icon('x')}</button>
          </div>
          <div class="modal-body">
            ${field('下载链接', `<input name="url" id="download-url" placeholder="https://example.com/file.zip" spellcheck="false" autofocus />`, '', true)}
            ${field('保存为', `<input name="fileName" placeholder="留空则使用链接中的文件名" />`, '文件名中的非法字符会被自动替换。')}
            <div class="form-note">${icon('folder')}<span>保存到：${esc(dir)}<br />可以在设置里更改下载文件夹。</span></div>
            <div class="field-error" id="download-error"></div>
          </div>
          <div class="modal-foot">
            <button type="button" class="btn btn-ghost" data-close>取消</button>
            <button type="submit" class="btn btn-primary" id="start-download">${icon('download')}开始下载</button>
          </div>
        </form>
      </div>
    </div>`;
  openModal(html);

  const form = document.querySelector('#download-form');
  const error = document.querySelector('#download-error');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const url = String(data.get('url') || '').trim();
    try {
      const parsed = new URL(url);
      if (!/^https?:$/.test(parsed.protocol)) throw new Error('只支持 http 或 https 链接');
    } catch {
      error.textContent = '请输入有效的 http 或 https 下载链接。';
      return;
    }
    error.textContent = '';
    const button = document.querySelector('#start-download');
    button.disabled = true;
    button.textContent = '正在创建…';
    try {
      await api.downloads.add({
        url,
        fileName: String(data.get('fileName') || '').trim(),
      });
      closeModal();
      if (state.route !== 'downloads') navigate('downloads');
      toast('下载任务已创建', 'success');
    } catch (err) {
      error.textContent = humanError(err);
      button.disabled = false;
      button.innerHTML = `${icon('download')}开始下载`;
    }
  });
}

export function openServerModal(gameId, serverId = null) {
  const game = state.games.find((item) => item.id === gameId);
  if (!game) return;
  const server = serverId ? (game.servers || []).find((item) => item.id === serverId) : null;
  const isSilver = game.builtinKey === 'silverpalace';
  const silverPathHint = isSilver
    ? '白银之城请选择游戏根目录下的 SilverPalaceClient.exe（UE 引导器），不要选 SilverPalaceClient-Win64-Shipping.exe；官方启动器 exe 请在「设置 → 行为」里单独指定。'
    : '不同服务器的客户端通常安装在不同目录，请选择对应客户端的启动程序。';
  const silverRootHint = isSilver
    ? '游戏根目录是包含 SilverPalaceClient.exe、SilverPalace 与 Engine 文件夹的那一层。托管启动时，官方启动器也必须指向同一份游戏，否则它可能会重新下载。'
    : '硬链接会在两个服务器的根目录之间比较文件。有些客户端把游戏文件放在启动程序的上一级目录，可以在这里手动指定。';
  const html = `
    <div class="modal-backdrop" data-backdrop>
      <div class="modal narrow" role="dialog" aria-modal="true">
        <form id="server-form" novalidate>
          <div class="modal-head">
            <div>
              <h2>${server ? '编辑服务器' : '添加服务器'}</h2>
              <p>${esc(game.name)} · 为这个服务器的客户端指定启动程序。</p>
            </div>
            <button type="button" class="modal-close" data-close title="关闭">${icon('x')}</button>
          </div>
          <div class="modal-body">
            <div class="form-note">${icon('info')}<span>${isSilver ? silverPathHint : '启动器会用启动程序所在的文件夹作为这个服务器的根目录，硬链接只会在两个服务器的根目录之间比较文件。'}</span></div>
            ${field(
              '服务器名称',
              `<input name="name" maxlength="40" value="${esc(server ? server.name : '')}" placeholder="例如：B服、国际服" autofocus />`,
              '',
              true
            )}
            ${field(
              '启动程序',
              `<div class="input-group">
                <input name="path" id="server-path" value="${esc(server ? server.path : '')}" placeholder="${isSilver ? '选择 SilverPalaceClient.exe' : '选择这个服务器的 .exe'}" spellcheck="false" />
                <button type="button" class="btn btn-ghost" id="pick-server-exe">${icon('folder')}浏览</button>
              </div>`,
              isSilver ? '必须是游戏根目录下的 SilverPalaceClient.exe；选成 Shipping.exe 或官方启动器会被拒绝。' : '不同服务器的客户端通常安装在不同目录，请选择对应客户端的启动程序。'
            )}
            <div class="field">
              <label>根目录（安装目录）</label>
              <div class="path-box">
                <input id="server-root" value="${esc(server && server.root ? server.root : '')}" placeholder="留空时自动使用启动程序所在文件夹" spellcheck="false" style="flex:1;min-width:0" />
                <button type="button" class="btn btn-ghost" id="pick-server-root">${icon('folder')}浏览</button>
              </div>
              <span class="hint">${silverRootHint}</span>
            </div>
            <div class="field-error" id="server-error"></div>
          </div>
          <div class="modal-foot">
            <button type="button" class="btn btn-ghost" data-close>取消</button>
            <button type="submit" class="btn btn-primary" id="save-server">${server ? '保存修改' : '添加服务器'}</button>
          </div>
        </form>
      </div>
    </div>`;
  openModal(html);

  const form = document.querySelector('#server-form');
  const pathInput = document.querySelector('#server-path');
  const rootInput = document.querySelector('#server-root');
  const error = document.querySelector('#server-error');

  function syncRootFromPath() {
    if (rootInput.dataset.manual === '1') return;
    const value = pathInput.value.trim();
    rootInput.value = value ? value.replace(/[\\/][^\\/]+$/, '') : '';
  }
  pathInput.addEventListener('input', syncRootFromPath);
  rootInput.addEventListener('input', () => { rootInput.dataset.manual = '1'; });
  syncRootFromPath();

  document.querySelector('#pick-server-exe').addEventListener('click', async () => {
    const picked = await api.pick.executable();
    if (!picked) return;
    pathInput.value = picked;
    rootInput.dataset.manual = '0';
    syncRootFromPath();
    const name = form.querySelector('[name="name"]');
    if (!name.value.trim()) {
      name.value = game.builtin ? '另一个服务器' : '默认';
      name.select();
    }
  });

  document.querySelector('#pick-server-root').addEventListener('click', async () => {
    const picked = await api.pick.directory();
    if (!picked) return;
    rootInput.value = picked;
    rootInput.dataset.manual = '1';
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const serverPath = String(data.get('path') || '').trim();
    const serverRoot = String(data.get('root') || '').trim();
    const name = String(data.get('name') || '').trim();
    if (!name) {
      error.textContent = '先给这个服务器起一个名字。';
      return;
    }
    if (!serverPath) {
      error.textContent = '请选择这个服务器的启动程序。';
      return;
    }
    const button = document.querySelector('#save-server');
    button.disabled = true;
    try {
      let warning = '';
      let redirected = false;
      if (server) {
        const result = await api.servers.update({ gameId, serverId: server.id, name, path: serverPath, root: serverRoot });
        warning = (result && result.warning) || '';
        redirected = Boolean(result && (result.redirected || result.switched));
        toast(redirected ? '已自动切换到识别出的渠道' : (warning ? '已按你的选择保存' : '服务器配置已更新'), 'success');
      } else {
        const result = await api.servers.add({ gameId, name, path: serverPath, root: serverRoot });
        warning = (result && result.warning) || '';
        redirected = Boolean(result && result.redirected);
        toast(redirected ? '已识别并切换到对应渠道' : '服务器已添加', 'success');
      }
      if (warning) setTimeout(() => toast(warning, 'info'), 400);
      closeModal();
      if (redirected) {
        // closeModal 自己会 render 一次；再显式 render 是为了确保当前启动页
        // （而不是服务器管理页）立即显示新渠道与对应的官方启动器按钮。
        render({ preserveScroll: true });
      }
    } catch (err) {
      error.textContent = humanError(err);
      button.disabled = false;
    }
  });
}

/*
 * ── 一键下载弹窗（未安装游戏） ─────────────────────────────────────────
 * 启动页「下载游戏」按钮走这里：选渠道 → 选目录 → 空间预估 → 开始下载。
 * 进度复用 sophon:progress 通道，任务面板 / 暂停 / 停止 / 最小化都和硬链接任务同一套。
 */
/** 支持一键下载的内置游戏 → 下载引擎（与主进程 DOWNLOADABLE_KEYS 保持一致）。 */
export const DOWNLOAD_GAME_ENGINES = {
  genshin: 'sophon',
  starrail: 'sophon',
  zzz: 'sophon',
  bh3: 'sophon',
  endfield: 'endfield',
  arknights: 'endfield',
  // 鸣潮：三渠道全走库洛官方 index.json 清单引擎（与主进程 kuro-packs.js 同源）
  wutheringwaves: 'kuro',
  /*
   * 星布谷地（hyg，2026-12-02）。必须在这里登记，否则点「下载游戏」会直接走
   * 下面的「暂不支持自动下载」弹窗，提示「官方没有开放的版本清单接口」——
   * 而那句解释对它是错的：后端早就支持了。
   *
   * 依据（全部实跑过，不是推测）：
   *   · 主进程 main.js 的 DOWNLOADABLE_KEYS 里 `hyg: 'sophon'`；
   *   · servers-ipc 的下载闸门 gameChannels.can(hyg, official|global, 'download') 放行；
   *   · sophon.fetchBranch → fetchBuild → ensureManifest 实测拿到
   *     tag 1.0.0 / build_id MGbZdCUERe2N / 2244 文件 / 13163 分块 / 13.204 GiB。
   * 漏的只是前端这张表 —— 这正是本项目反复出现的那类「同一份名单散在多处」的坑。
   */
  hyg: 'sophon',
};

/** 暂不支持自动下载的游戏 → 官网入口（弹窗里如实说明后跳转）。 */
export const DOWNLOAD_UNSUPPORTED_SITES = {
  neverness: 'https://yh.wanmei.com/',
};

/*
 * 某个渠道能不能走「一键下载」—— 判据只有后端一份。
 *
 * 以前这里是一张手抄的 DOWNLOAD_CHANNELS_OK 白名单（崩坏3 只 official、明日方舟
 * 只官服 + Yostar 三区），跟后端 electron/game-channels.js 的 DOWNLOADABLE_KEYS
 * 和 main.js 的 engineFor 各写一份；后端改了渠道能力，前端这份不会跟着变，于是
 * 「界面给了入口、点下去在 estimate 阶段才报错」。现在后端在 publicGame 里给每个
 * server 挂上 caps: { link, download, repair, update, predownload, switchIni }，
 * 前端直接读 server.caps.download，界面入口跟后端能力永远同源。
 *
 * 第二个参数既接受服务器对象（下载弹窗的正常路径，手上就是这个对象，直接读它的
 * caps 最准），也接受裸 channel 字符串（按渠道名回 game.servers 里找那一条）。
 * 读不到 caps 时（缓存里的旧 games 快照、手写的测试数据）退回下面这张老白名单，
 * 行为跟改造前逐字一致，不会凭空多出入口 —— 尤其不能把 arknights 的 bilibili /
 * taiwan 放进来：后端 main.js 的 downloadPackProfile 对这两个渠道会直接抛错。
 */
export const DOWNLOAD_FALLBACK_CHANNELS_OK = {
  bh3: ['official'],
  arknights: ['official', 'global-en', 'global-jp', 'global-kr'],
};

export function downloadChannelOk(game, channel) {
  // 形参既可能是渠道名，也可能是 server 对象（下载弹窗手上就是对象，直接读它最准）
  const isServer = Boolean(channel) && typeof channel === 'object';
  const ch = String((isServer ? channel.channel : channel) || '');
  const server = isServer
    ? channel
    : ((game && game.servers) || []).find((item) => String((item && item.channel) || '') === ch);
  const caps = server && server.caps;
  // 后端明确给了布尔值就以它为准（包括 false —— 那是后端说「这个渠道下不了」）
  if (caps && typeof caps.download === 'boolean') return caps.download;
  const allowed = DOWNLOAD_FALLBACK_CHANNELS_OK[game && game.builtinKey];
  if (!allowed) return true;
  return allowed.includes(ch);
}

/*
 * 明日方舟的 EN / JP / KR 是三套独立客户端（主程序、平台库、资源包都不同），
 * 绝不能装进同一个目录互相覆盖。目录名跟官方 Yostar 客户端一致，用户以后要拿
 * 官方启动器接管也能直接认出来。
 */
export const YOSTAR_DIR_NAMES = {
  'global-en': 'Arknights_EN',
  'global-jp': 'Arknights_JP',
  'global-kr': 'Arknights_KR',
};

/*
 * 库洛（鸣潮）三渠道同样是三套独立客户端，主程序和资源都不通用。
 * 以前这里不带渠道后缀，国际服和官服默认会装进同一个目录，
 * 一路回车就把官服目录覆盖了。现在按渠道分开（名字跟 main.js 里的
 * GAME_DETECTION 预设一致）。
 */
export const KURO_DIR_NAMES = {
  official: 'wutheringwaves-official',
  bilibili: 'wutheringwaves-bilibili',
  global: 'wutheringwaves-global',
};

/**
 * 未安装游戏的默认安装目录。
 *
 * ★ 2026-11-25 改：以前这里是自己拼 `<盘符>\HuaXiaoLingGames\<builtinKey>`，
 *   结果跟启动器的下载目录设置（`settings.downloadDir`，默认 `<程序目录>\花筱灵下载`）
 *   完全脱节 —— 用户在设置里选的下载位置在这儿根本不生效，
 *   还会在游戏盘根目录凭空长出一个 `HuaXiaoLingGames` 空文件夹。
 *
 *   现在统一：**优先用用户在设置里定的下载目录**，游戏目录建在它下面。
 *   只有用户没设过时，才退回「跟着已装游戏的盘 + 花筱灵下载」。
 *
 *   目录名仍用 builtinKey（而不是中文名），因为个别老游戏对中文路径兼容差。
 */
export function defaultDownloadDir(game, channel = '') {
  const yostar = YOSTAR_DIR_NAMES[channel];
  const kuro = KURO_DIR_NAMES[channel];
  // 方舟用官方目录名（Arknights_EN 之类），库洛这里直接给完整叶名
  const leaf = yostar
    ? `${game.builtinKey || 'game'}-${yostar}`
    : (kuro || (game.builtinKey || 'game'));

  const configured = String((state.settings || {}).downloadDir || '').trim();
  if (configured) return `${configured.replace(/[\\/]+$/, '')}\\${leaf}`;

  /*
   * 没设过下载目录：跟着已装游戏的盘放，目录名用「花筱灵下载」——
   * 跟 settings 的默认值保持同一个名字，用户一看就知道这些是启动器下的东西。
   */
  const installedRoot = ((state.games || []).map((item) =>
    (item.servers || []).find((server) => server.exists && server.root)
  ).find(Boolean) || {}).root || '';
  const m = /^([a-zA-Z]:)[\\/]/.exec(installedRoot);
  const drive = m ? m[1] : 'C:';
  return `${drive}\\花筱灵下载\\${leaf}`;
}

/**
 * 「更新游戏」的进度面板。
 *
 * 这条入口以前只把进度打到启动页那颗按钮的一行字上（`dockUpdateText`），
 * 用户点完就只看见「正在更新…」，既没有百分比也没有覆盖量——原话是
 *
 * 现在开一个正式面板：顶部大百分比 + 剩余时间，中间三行子任务
 * （下载 / 安装 / 校验，各自完成量 · 总量 · 速度），底部进度条与停止按钮。
 * 面板只负责显示，任务本身还是 actions.js 里那条 `start-update-game` 在跑，
 * 两边通过 `state.gameUpdate.jobId` 对上号。
 */
export function openGameUpdateModal(gameId) {
  const game = state.games.find((item) => item.id === gameId);
  if (!game) return null;
  /* 这次弹窗只关心「这一款游戏」的更新状态（多款游戏可能同时在更新） */
  const running = typeof gameUpdateOf === 'function' ? gameUpdateOf(gameId) : null;
  const jobId = running ? running.jobId : '';

  const html = `
    <div class="modal-backdrop" data-backdrop>
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-head">
          <div>
            <h2>更新 ${esc(game.name)}</h2>
            <p id="gu-sub">正在准备…</p>
          </div>
          <div class="modal-head-actions">
            <button class="modal-close" id="gu-minimize" style="display:none" title="最小化，任务继续在后台跑">−</button>
            <button class="modal-close" data-close title="关闭">${icon('x')}</button>
          </div>
        </div>
        <div class="modal-body">
          <div class="gu-head">
            <strong class="gu-percent" id="gu-percent">0%</strong>
            <span class="gu-eta" id="gu-eta"></span>
          </div>
          <div class="progress-bar"><span id="gu-bar" style="width:0%"></span></div>
          <div class="progress-rows" id="gu-rows" hidden>
            <div class="progress-row" data-row="download" hidden>
              <span class="pr-icon">↓</span><span class="pr-label">下载</span>
              <span class="pr-value"></span><span class="pr-speed"></span>
            </div>
            <div class="progress-row" data-row="install" hidden>
              <span class="pr-icon">📦</span><span class="pr-label">安装</span>
              <span class="pr-value"></span><span class="pr-speed"></span>
            </div>
            <div class="progress-row" data-row="verify" hidden>
              <span class="pr-icon">✓</span><span class="pr-label">校验</span>
              <span class="pr-value"></span><span class="pr-speed"></span>
            </div>
          </div>
          <p class="gu-current" id="gu-current"></p>
          <div class="field-error" id="gu-error"></div>
        </div>
        <div class="modal-foot">
          <button class="btn btn-ghost" id="gu-stop" style="display:none">停止更新</button>
          <button class="btn btn-primary" data-close id="gu-done">知道了</button>
        </div>
      </div>
    </div>`;

  let rowState = {};
  let stopped = false;

  openModal(html, {
    onClose: () => {
      // 关窗不等于停止：任务在后台继续，用胶囊点回来
      if (typeof gameUpdateOf === 'function' ? gameUpdateOf(gameId) : null) {
        if (!stopped) setGameUpdate(gameId, { minimized: true });
        renderTaskDock();
      }
    },
  });

  const percentEl = document.querySelector('#gu-percent');
  const etaEl = document.querySelector('#gu-eta');
  const barEl = document.querySelector('#gu-bar');
  const subEl = document.querySelector('#gu-sub');
  const currentEl = document.querySelector('#gu-current');
  const errorEl = document.querySelector('#gu-error');
  const stopEl = document.querySelector('#gu-stop');
  const minimizeEl = document.querySelector('#gu-minimize');

  const minimize = () => {
    if (typeof gameUpdateOf === 'function' ? !gameUpdateOf(gameId) : true) return;
    setGameUpdate(gameId, { minimized: true });
    renderTaskDock();
    closeModal();
  };
  if (minimizeEl) minimizeEl.addEventListener('click', minimize);
  const closeX = document.querySelector('.modal-head [data-close]');
  if (closeX) {
    closeX.addEventListener(
      'click',
      (event) => {
        if (typeof gameUpdateOf === 'function' && !gameUpdateOf(gameId)) return;
        event.preventDefault();
        event.stopPropagation();
        minimize();
      },
      true
    );
  }
  if (stopEl) {
    stopEl.addEventListener('click', () => {
      stopped = true;
      if (stopEl) stopEl.textContent = '正在停止…';
      if (jobId) api.servers.cancelSophon(jobId).catch(() => {});
    });
  }

  /** 主进程进度事件 → 面板。只有 jobId 对得上才认，避免串到别的任务。 */
  const paint = (event) => {
    if (!event) return;
    if (event.jobId && jobId && event.jobId !== jobId) return;
    const totalBytes = Number(event.totalBytes) || 0;
    const bytesDone = Number(event.bytesDone) || 0;
    const percent = Number.isFinite(Number(event.percent)) && Number(event.percent) >= 0
      ? Math.max(0, Math.min(100, Number(event.percent)))
      : totalBytes > 0
        ? Math.max(0, Math.min(100, (bytesDone / totalBytes) * 100))
        : 0;
    if (percentEl) percentEl.textContent = `${Math.round(percent)}%`;
    if (barEl) barEl.style.width = `${event.phase === 'done' ? 100 : percent}%`;
    if (etaEl) {
      const eta = formatEta(event.etaSeconds);
      const speed = formatSpeedText(event.bytesPerSec);
      etaEl.textContent = [speed ? `${speed}/s` : '', eta ? `剩 ${eta}` : ''].filter(Boolean).join(' · ');
    }
    const phaseText = DOCK_UPDATE_PHASES[event.phase] || event.phase || '处理中…';
    if (subEl) subEl.textContent = event.phase === 'done' ? '更新完成' : phaseText;
    if (currentEl) currentEl.textContent = event.current || '';
    rowState = paintProgressRows('gu-rows', event, rowState);
    // 弹窗开着时同步给胶囊，最小化后立刻就是最新进度
    if (typeof gameUpdateOf === 'function' && gameUpdateOf(gameId)) {
      setGameUpdate(gameId, { percent, label: phaseText });
      renderTaskDock();
    }
  };

  /* 面板自己订阅：不依赖 actions.js 那条订阅还在不在 */
  const off = typeof api.onPredownloadProgress === 'function' ? api.onPredownloadProgress(paint) : null;
  const offSophon = typeof api.onSophonProgress === 'function' ? api.onSophonProgress(paint) : null;
  const offEndfield = typeof api.onEndfieldProgress === 'function' ? api.onEndfieldProgress(paint) : null;

  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    for (const fn of [off, offSophon, offEndfield]) {
      if (typeof fn === 'function') {
        try {
          fn();
        } catch {
          /* 解绑失败不影响关窗 */
        }
      }
    }
  };
  /* openModal 的 onClose 不支持叠加，这里用 MutationObserver 之外更简单的一条路：
     关窗时由 closeModal 调用 modalOnClose，所以把清理挂到那上面。 */
  const previousClose = modalOnClose;
  __set_modalOnClose(() => {
    cleanup();
    if (typeof previousClose === 'function') {
      try {
        previousClose();
      } catch {
        /* 前一个回调失败不阻塞关窗 */
      }
    }
  });

  return { paint, cleanup };
}

/**
 * 下载入口开不出「下载弹窗」时，也要开一个小窗把原因写清楚。
 *
 * 以前这几种情况只弹一条 toast 就 return：已有任务在跑、这个游戏没有可用渠道。
 * toast 两秒就没了，用户点完只看到「没反应」，反馈过来就是「下载弹窗打不开」。
 * 现在一律开窗说明，能顺手做的事（回到进行中的任务 / 打开官网）直接给按钮。
 */
export function openDownloadNotice({ title, note, bodyHtml = '', actions = [] }) {
  openModal(`
    <div class="modal-backdrop" data-backdrop>
      <div class="modal narrow" role="dialog" aria-modal="true">
        <div class="modal-head">
          <div>
            <h2>${esc(title)}</h2>
            <p>${esc(note)}</p>
          </div>
          <button class="modal-close" data-close title="关闭">${icon('x')}</button>
        </div>
        ${bodyHtml ? `<div class="modal-body">${bodyHtml}</div>` : ''}
        <div class="modal-foot">
          <button class="btn btn-ghost" data-close>知道了</button>
          ${actions.join('')}
        </div>
      </div>
    </div>`);
}

export function openGameDownloadModal(gameId) {
  const game = state.games.find((item) => item.id === gameId);
  // 点了没反应是最难排查的一种「bug」：宁可开窗说一句，也不要静默 return
  if (!game) {
    openDownloadNotice({
      title: '找不到这个游戏',
      note: '这条游戏记录已经不在了。',
      bodyHtml: `<p class="sw-note">${icon('info', 'xs')}<span>可能是刚在游戏库删掉、或者数据还没刷新。回到游戏库看一眼，列表里没有的话用启动页的「自动检测」重新扫一次。</span></p>`,
    });
    return;
  }

  /*
   * 没接入下载管线，分两种，别用同一句话糊过去：
   *   · builtinKey 认得出（异环）：官方确实没有开放的版本清单接口，给官网入口；
   *   · builtinKey 是空的：启动器压根没认出这是哪款游戏，用户看到的「暂不支持」
   *     会被理解成「这游戏你们不做」，实际是他那条游戏记录没关联上。
   */
  if (!DOWNLOAD_GAME_ENGINES[game.builtinKey]) {
    const site = DOWNLOAD_UNSUPPORTED_SITES[game.builtinKey] || '';
    const known = Boolean(game.builtinKey);
    openDownloadNotice({
      title: known ? '暂不支持自动下载' : '没认出这是哪款游戏',
      note: known ? `${game.name} 还没有接入一键下载。` : `${game.name} 没有关联到已支持的游戏类型。`,
      bodyHtml: `<p class="sw-note">${icon('info', 'xs')}<span>${
        known
          ? '这款游戏暂时不能在启动器里直接下载安装：官方没有开放的版本清单接口。请先前往官网下载安装，装好后再用启动页的「自动检测」或「路径选择」把客户端指进来。'
          : '启动器没拿到这款游戏的类型，所以不知道该调哪条下载接口。可以在「游戏库」里删掉这一条，再用启动页的「自动检测」重新扫一次；如果已经装好了，直接用「路径选择」把客户端目录指给启动器就行。'
      }</span></p>`,
      actions: site
        ? [
            `<button class="btn btn-primary" data-action="open-external" data-url="${esc(site)}">${icon('external')}打开官网</button>`,
          ]
        : [],
    });
    return;
  }

  /*
   * 已有硬链接 / 更新 / 下载任务在跑时不再叠加：下载队列和硬链接队列共用一套任务面板，
   * 这里不排队，避免排到的下载任务被 openSophonModal 顶成硬链接弹窗。
   *
   * 但「不叠加」不等于「不给反馈」：以前这里只 toast 一句就 return，用户点完
   * 什么都没看到，只会以为按钮坏了。现在开窗说清在跑什么，并给一个直接跳回去的按钮。
   */
  /*
   * busyJob 的取法以前是 `activeSophonJob || busyJobs[0]`，这是个陷阱：
   * activeSophonJob 只是「界面上当前挂着的那一单」，任务跑完/失败后它并不会
   * 自动复位 —— 于是错误分支留下一条 error 任务 + 一个还指着它的 activeSophonJob，
   * 下次点「下载游戏」就被判成「有一个任务正在进行」，永远打不开。
   * （2026-12-07 回归实测：失败后重开被这句拦住。）
   *
   * 现在两边都必须「真的在跑」才算 busy：activeSophonJob 要 status 在跑、
   * 或者它自己标了 started 且没进结束态；否则一律当作不占位。
   */
  const ACTIVE_STATUSES = ['starting', 'running', 'queued'];
  const isLive = (job) => Boolean(job) && ACTIVE_STATUSES.includes(job.status) && !job.error;
  const busyJobs = sophonJobs.filter(isLive);
  const activeLive = activeSophonJob && isLive(activeSophonJob) ? activeSophonJob : null;
  const busyJob = activeLive || busyJobs[0] || null;
  if (busyJob) {
    /*
     * 再区分这次「在跑」到底是真任务还是占位条：
     *   · 真任务：用户点了「开始下载」，主进程已经开始读清单 —— 该拦；
     *   · 占位条：只是打开过下载弹窗（push 时给的就是 starting），用户并没开始 ——
     *     这条没有任何进程在干活，拦它就是「永远打不开下载」。
     *
     * 判据用 job.started：只有下载弹窗在用户点「开始下载」时才把它置真。
     */
    const reallyRunning = Boolean(busyJob.started) || ['running', 'queued'].includes(busyJob.status);
    if (!reallyRunning) {
      /*
       * 占位条：直接摘掉，让用户正常开下载弹窗。
       * 不清的话它会一直占着位置，这次拦住、下次还拦住。
       */
      __set_sophonJobs(sophonJobs.filter((item) => item !== busyJob));
      if (activeSophonJob === busyJob) __set_activeSophonJob(null);
      renderTaskDock();
    } else {
      const summary = busyJobs.length
        ? busyJobs
            .map((job) => `${job.gameName || ''}${job.serverName ? ` · ${job.serverName}` : ''}（${job.status === 'queued' ? '排队中' : '进行中'}）`)
            .join('；')
        : `${busyJob.gameName || ''}${busyJob.serverName ? ` · ${busyJob.serverName}` : ''}（进行中）`;
      openDownloadNotice({
        title: '有一个任务正在进行',
        note: '同一时间只跑一个下载 / 硬链接任务。',
        bodyHtml: `<p class="sw-note">${icon('info', 'xs')}<span>正在跑：${esc(summary)}。两个任务同时写同一个游戏目录会互相覆盖，所以这里先不开始新的。等它跑完再点一次「下载游戏」就行；也可以先回到那个任务看进度。</span></p>`,
        actions: busyJob.id
          ? [
              `<button class="btn btn-primary" data-action="focus-sophon" data-id="${esc(busyJob.id)}">${icon('download')}回到这个任务</button>`,
            ]
          : [],
      });
      return;
    }
  }

  const servers = (game.servers || []).filter((server) => !server.exists || server.incomplete);
  const allChoices = servers.length ? servers : game.servers || [];
  // 渠道能不能下载由后端 caps.download 说了算（downloadChannelOk 里做兜底）：
  // 崩坏3 官服 / 国际服、明日方舟官服 + Yostar 三区有清单，其余渠道在这里就被滤掉，
  // 不会出现「选了才在 estimate / download 阶段报错」的情况。
  const choices = allChoices.filter((server) => downloadChannelOk(game, server));
  if (!choices.length) {
    // 有服务器记录、但都被后端 caps.download=false 滤掉了 → 是「只有下不了的渠道」；
    // 一条记录都没有 → 是游戏没被识别全，两种说法差很多。
    const hasAnyServer = (game.servers || []).length > 0;
    openDownloadNotice({
      title: hasAnyServer ? '这个游戏还没有可下载的渠道' : '没有拿到这个游戏的服务器信息',
      note: hasAnyServer ? `${game.name} 目前只有还没实测过的渠道。` : `${game.name} 的服务器列表是空的。`,
      bodyHtml: `<p class="sw-note">${icon('info', 'xs')}<span>${
        hasAnyServer
          ? '启动器只把实际验证过的渠道放进下载弹窗，避免选了之后才在获取版本时报错。可以先用官方启动器装好，再用「路径选择」把目录指进来；装好之后这里会直接变成「开始游戏」。'
          : '多半是这条游戏记录不完整（比如手动添加时没选游戏类型）。到「游戏库」删掉它，用启动页的「自动检测」重新扫一次，就能拿到完整渠道。'
      }</span></p>`,
    });
    return;
  }
  /*
   * 新任务开始：把上一次收在坞里的旧弹窗丢掉，免得点任务条时挂回来的是上一单的界面。
   *
   * ★ 2026-12-07：但「刚失败、用户想回看原因」那个 stash 不能丢。
   * 用户关掉失败窗口后，启动页面板会留一条「下载失败，点这里看原因」；
   * 如果他点的是启动页那颗「下载游戏」大按钮，走到这里就会把失败界面丢掉，
   * 打开一个崭新的初始窗口 —— 错误原因没了，等于白留。
   * 判据：stash 里那份对应的任务还处在 error 态就留着（交给 restoreTaskModal），
   * 否则照旧丢掉。
   */
  const hasFailedStash = Boolean(hiddenTaskModalClose) && sophonJobs.some((item) => item.error);
  if (!hasFailedStash) dropStashedTaskModal();
  const jobId = `dl-${Date.now()}-${Math.random().toString(16).slice(2)}`;

  const channelOptions = choices
    .map(
      (server, index) => `
      <label class="dl-channel${index === 0 ? ' is-active' : ''}">
        <input type="radio" name="dl-channel" value="${esc(server.channel)}" ${index === 0 ? 'checked' : ''} />
        <span class="dl-channel-dot"></span>
        <span class="dl-channel-copy">
          <strong>${esc(server.name)}</strong>
          <small>${esc(serverChannelTag(game, server) || server.channel)}</small>
        </span>
      </label>`
    )
    .join('');

  const html = `
    <div class="modal-backdrop" data-backdrop>
      <div class="modal modal-download" role="dialog" aria-modal="true">
        <div class="modal-head">
          <div>
            <h2>下载游戏 · ${esc(game.name)}</h2>
            <p>从官方清单完整下载安装，装完自动填好服务器路径。</p>
          </div>
          <div class="modal-head-actions">
            <button class="modal-close" id="dl-minimize" style="display:none" title="最小化到任务面板">−</button>
            <button class="modal-close" data-close title="关闭">${icon('x')}</button>
          </div>
        </div>
        <div class="modal-body">
          <p class="sw-note">${icon('info', 'xs')}<span>下载使用官方渠道的版本清单与分块，逐文件校验后落盘；整个过程保持游戏关闭。</span></p>
          <div class="field">
            <label>下载渠道</label>
            <div class="dl-channels">${channelOptions}</div>
          </div>
          <div class="field">
            <label>安装目录</label>
            <div class="input-group">
              <input id="dl-dir" value="${esc(defaultDownloadDir(game, choices[0].channel))}" spellcheck="false" />
              <button type="button" class="btn btn-ghost" id="dl-detect" title="扫描注册表和常见目录，找已经装好的客户端">${icon('refresh')}自动检测</button>
              <button type="button" class="btn btn-ghost" id="dl-browse" title="选择安装目录">${icon('folder')}浏览</button>
            </div>
            <span class="hint">默认跟随现有游戏的安装盘；也可以直接输入一个不存在的目录，下载时会自动创建。</span>
          </div>
          <div class="sw-sum">
            <div class="sw-sum-row">
              <span class="sw-sum-k">目标版本</span>
              <span class="sw-sum-v" id="dl-sum-tag">统计中…</span>
            </div>
            <div class="sw-sum-row">
              <span class="sw-sum-k">需要下载</span>
              <span class="sw-sum-v" id="dl-sum-size">统计中…</span>
            </div>
            <div class="sw-sum-row">
              <span class="sw-sum-k">目标盘剩余</span>
              <span class="sw-sum-v" id="dl-sum-free">统计中…</span>
            </div>
            <div class="sw-sum-row">
              <span class="sw-sum-k">空间判断</span>
              <span class="sw-sum-v" id="dl-sum-space">统计中…</span>
            </div>
            <p class="sw-sum-hint" id="dl-sum-hint">体积来自官方清单，语音包按设置里勾选的语言计算。</p>
          </div>
          <ol class="sw-stages" id="dl-stages">
            ${SOPHON_STAGES.map(
              (stage, index) => `
              <li class="sw-stage" data-index="${index}">
                <span class="sw-stage-dot">${index + 1}</span>
                <span class="sw-stage-label">${esc(stage.label)}</span>
                <span class="sw-stage-bar"><i></i></span>
                <span class="sw-stage-value"></span>
              </li>`
            ).join('')}
          </ol>
          <div class="link-progress" id="dl-progress" style="display:none">
            <div class="link-progress-head">
              <strong id="dl-phase">准备中…</strong>
              <span id="dl-count"></span>
            </div>
            <div class="progress-bar"><span id="dl-bar" style="width:0%"></span></div>
            <div class="link-progress-meta">
              <span id="dl-stats"></span>
              <span id="dl-current"></span>
            </div>
            <div class="progress-rows" id="dl-rows" hidden>
              <div class="progress-row" data-row="download" hidden>
                <span class="pr-icon">↓</span><span class="pr-label">下载</span>
                <span class="pr-value"></span><span class="pr-speed"></span>
              </div>
              <div class="progress-row" data-row="install" hidden>
                <span class="pr-icon">📦</span><span class="pr-label">安装</span>
                <span class="pr-value"></span><span class="pr-speed"></span>
              </div>
              <div class="progress-row" data-row="verify" hidden>
                <span class="pr-icon">✓</span><span class="pr-label">校验</span>
                <span class="pr-value"></span><span class="pr-speed"></span>
              </div>
            </div>
          </div>
          <div class="sw-result" id="dl-result" hidden>
            <strong class="sw-result-title">下载完成</strong>
            <div class="sw-result-grid" id="dl-result-grid"></div>
            <p class="sw-result-note" id="dl-result-note"></p>
          </div>
          <div class="field-error" id="dl-error"></div>
        </div>
        <div class="modal-foot">
          <button class="btn btn-ghost" data-close>关闭</button>
          <button class="btn btn-ghost" id="dl-pause" style="display:none">暂停</button>
          <button class="btn btn-ghost" id="dl-cancel" style="display:none">停止</button>
          <button class="btn btn-primary" id="dl-start">${icon('download')}开始下载</button>
        </div>
      </div>
    </div>`;

  /*
   * 关窗回调单独拿个名字：任务收进任务坞再从任务条挂回来时，要把它一起装回去。
   *
   * ★ 2026-12-07 用户报「关掉后没对应的地方打开和显示」的真正根因就在这里。
   *
   * 打开弹窗时上面那句 `sophonJobs.push(job)` 就把这一条挂成了 status='starting'，
   * 目的只是让内联面板立刻可见。但如果用户**还没点「开始下载」**就关窗，
   * 以前这里的 else 分支只做了 pruneSophonHistory() + renderTaskDock()：
   *   · prune 只裁「已结束」的（done/error/cancelled），starting 不在其列；
   *   · renderTaskDock 现在只是转发 updateTaskPanel()，而面板读的是 state.task，
   *     push(job) 并没有写 state.task。
   * 结果就是：**一条看不见、也没有任何 UI 能点开它的 starting 任务永久留在队列里**。
   * 它的后果不是「少个入口」，而是下次点「下载游戏」直接被
   * openGameDownloadModal 开头的 busyJob 判断拦下来，永远弹「有一个任务正在进行」——
   * 用户看到的正是「关掉之后再也打不开下载」。
   *
   * 所以关窗时必须按「这一单到底跑没跑过」分两种收尾，不能一概留着。
   */
  const taskOnClose = () => {
    if (running) {
      // 窗口在跑任务时被关掉：不取消下载，收进内联面板继续跑
      minimized();
      return;
    }
    if (!started) {
      /*
       * 一次都没点过「开始下载」：这不是一个任务，只是「开了个窗又关了」。
       * 把占位的这条从队列里摘掉，并把 activeSophonJob / sophonUi 一并复位，
       * 否则下次进来还是被当成「有任务在跑」。
       */
      __set_sophonJobs(sophonJobs.filter((item) => item !== job));
      if (activeSophonJob === job) __set_activeSophonJob(null);
      __set_sophonUi(null);
      taskModalGuard = null;
      document.body.classList.remove('sophon-minimized');
      renderTaskDock();
      return;
    }
    /*
     * 跑过但已结束（完成 / 失败 / 取消）。
     *
     * ★ 2026-12-07：失败这一条要**连同界面一起**留住。
     *
     * 界面本身已经由上面的 taskModalGuard 在清空 DOM 之前收进 stash 了
     * （见那段注释：guard 是唯一来得及的时机）。这里只负责把队列收拾干净 ——
     * 包括**别让 pruneSophonHistory 把刚失败这条裁掉**，否则面板随之消失，
     * 用户又回到「没地方打开」。
     */
    if (job.error && !finishedOk) {
      const endedNow = sophonJobs.filter((item) => ['done', 'error', 'cancelled'].includes(item.status));
      if (endedNow.length > 2 && endedNow.includes(job)) {
        const drop = new Set(endedNow.filter((item) => item !== job).slice(0, endedNow.length - 2));
        __set_sophonJobs(sophonJobs.filter((item) => !drop.has(item)));
      }
      renderTaskDock();
      return;
    }
    pruneSophonHistory();
    renderTaskDock();
    if (finishedOk) {
      // 关窗后按最新状态重绘启动页：已装好的游戏这里会变回「开始游戏」
      render({ preserveScroll: true });
    }
  };
  openModal(html, {
    onClose: taskOnClose,
    onBackdrop: () => {
      if (running) minimized();
      else closeModal();
    },
  });

  const start = document.querySelector('#dl-start');
  const cancel = document.querySelector('#dl-cancel');
  const pause = document.querySelector('#dl-pause');
  const minimizeBtn = document.querySelector('#dl-minimize');
  const progress = document.querySelector('#dl-progress');
  const errorBox = document.querySelector('#dl-error');
  const dirInput = document.querySelector('#dl-dir');
  const backdrop = document.querySelector('.modal-backdrop');
  // 三区是独立客户端：换渠道时把「还是默认目录」的输入框一起换掉，
  // 但用户手改过目录就不要覆盖（只认与上一次默认值完全相等的情况）。
  let autoDir = defaultDownloadDir(game, choices[0].channel);

  const job = {
    id: jobId,
    gameId,
    serverId: choices[0].id,
    gameName: game.name,
    serverName: choices[0].name,
    mode: 'download',
    status: 'starting',
    percent: 0,
    phase: '准备中…',
    stats: '',
    /*
     * started 是「用户真的点过开始下载」的标记，和 status 分开记。
     * status 会在结束/取消后变化，关窗时靠它分不清「开了窗没开始」和「跑完了」；
     * openGameDownloadModal 的 busy 判断也读这个字段来决定该不该拦住入口
     * （详见那一段的注释与 taskOnClose）。
     */
    started: false,
  };
  // 任务面板立刻可见：打开弹窗就算挂上任务，最小化后左下角能看到它
  sophonJobs.push(job);
  renderTaskDock();

  let running = false;
  let paused = false;
  let cancelled = false;
  let finishedOk = false;
  let unsubscribe = null;
  /*
   * 这一单有没有真的开始过（点过「开始下载」）。
   *
   * 和 running 的区别：running 在结束/取消后会被置回 false，而 started 一旦
   * 点过就永远是 true。关窗时要靠它区分「开了窗没开始」和「跑完了收尾」——
   * 前者要从队列里摘掉（否则变成永远打不开下载的僵尸任务），后者要留结果。
   */
  let started = false;
  /* 三行子任务（下载 / 安装 / 校验）各自的累计记忆，阶段切换时不闪空 */
  let dlRowState = {};

  const hideDock = () => {
    if (activeSophonJob === job) __set_activeSophonJob(null);
    __set_sophonUi(null);
    taskModalGuard = null;
    document.body.classList.remove('sophon-minimized');
    renderTaskDock();
  };

  // 跑着的时候被关窗（✕ / Esc / 点遮罩）→ 收进任务坞，而不是把界面销毁
  /*
   * 失败 / 完成之后关窗，也要保住界面。
   *
   * closeModal() 的执行顺序是：先跑 taskModalGuard → 再 innerHTML='' → 最后才调
   * modalOnClose（也就是 taskOnClose）。等 taskOnClose 跑起来时 DOM 已经被清空，
   * 那时再调 stashTaskModal(backdrop) 是存不到东西的（backdrop.parentNode 已经没了）。
   *
   * 所以失败态的保命动作必须放在 guard 里 —— 这是唯一在清空之前执行、
   * 又拿得到 backdrop 的时机。运行中被关仍然是「最小化继续跑」。
   */
  taskModalGuard = () => {
    if (!backdrop || !dom.modalRoot.contains(backdrop)) return false;
    if (running) {
      hiddenTaskModalClose = taskOnClose;
      stashTaskModal(backdrop);
      return true;
    }
    if (job.error && !finishedOk) {
      hiddenTaskModalClose = taskOnClose;
      stashTaskModal(backdrop);
      return true;
    }
    return false;
  };

  // 最小化：弹窗藏起来，任务留在左下角任务面板里继续跑
  const minimized = () => {
    if (!running) return;
    // 整块 DOM 拔下来存着：中途开别的弹窗也不会把它冲掉，点任务条能原样挂回去
    hiddenTaskModalClose = taskOnClose;
    stashTaskModal(backdrop);
    document.body.classList.add('sophon-minimized');
    job.status = 'running';
    __set_activeSophonJob(job);
    renderTaskDock();
    __set_sophonUi({
      restore: () => {
        restoreTaskModal();
      },
      cancel: () => {
        cancelled = true;
        running = false;
        job.status = 'cancelled';
        api.servers.cancelSophon(jobId).catch(() => {});
        dropStashedTaskModal();
        closeModal();
        hideDock();
        pruneSophonHistory();
      },
    });
  };

  minimizeBtn.addEventListener('click', minimized);

  // 右上角 ✕ 在跑任务时改成最小化，别让人误触把窗口关了以为任务没了
  const closeX = document.querySelector('.modal-head [data-close]');
  if (closeX) {
    closeX.addEventListener(
      'click',
      (event) => {
        if (running) {
          event.preventDefault();
          event.stopPropagation();
          minimized();
        }
      },
      true
    );
  }

  const updateDock = (phaseLabel, percent, stats, current, stage) => {
    job.phase = phaseLabel;
    job.percent = Math.max(0, Math.min(100, percent));
    job.stats = stats;
    job.current = current || '';
    if (stage !== undefined) job.stage = stage;
    if (activeSophonJob === job) renderTaskDock();
  };

  /* 阶段条只往前走：复用硬链接弹窗那套 SOPHON_STAGES，两处说法保持一致 */
  const stageBox = document.querySelector('#dl-stages');
  const stageNodes = stageBox ? [...stageBox.querySelectorAll('.sw-stage')] : [];
  /* 每一步自己的进度：走到哪一步哪一步的条在动，走完停在 100%，下一步从 0 起 */
  const stagePercent = SOPHON_STAGES.map(() => 0);
  const stagePhase = SOPHON_STAGES.map(() => '');
  let stageIndex = -1;

  const paintStageBars = () => {
    stageNodes.forEach((node, i) => {
      const fill = node.querySelector('.sw-stage-bar i');
      const value = node.querySelector('.sw-stage-value');
      const percent = Math.max(0, Math.min(100, stagePercent[i] || 0));
      if (fill) fill.style.width = `${percent}%`;
      if (value) {
        value.textContent = percent >= 100 ? '100%' : percent > 0 ? `${percent.toFixed(0)}%` : '';
      }
      node.classList.toggle('has-progress', percent > 0);
    });
  };

  const paintStages = (index, progress) => {
    if (!stageBox) return;
    if (index >= 0) {
      stageIndex = Math.max(stageIndex, index);
      if (progress) {
        // 同一步里换了个子阶段（硬链接完开始覆盖渠道文件）就把这条从 0 重走
        if (progress.phase && progress.phase !== stagePhase[stageIndex]) {
          stagePhase[stageIndex] = progress.phase;
          stagePercent[stageIndex] = 0;
        }
        const value = Number(progress.percent) || 0;
        stagePercent[stageIndex] = Math.max(stagePercent[stageIndex], Math.min(100, value));
      }
    }
    const finishedAll = stageIndex >= SOPHON_STAGES.length - 1;
    stageNodes.forEach((node, i) => {
      const isDone = finishedAll || i < stageIndex;
      node.classList.toggle('is-done', isDone);
      node.classList.toggle('is-active', !finishedAll && i === stageIndex);
      node.querySelector('.sw-stage-dot').textContent = isDone ? '✓' : String(i + 1);
      if (isDone) stagePercent[i] = 100;
    });
    paintStageBars();
  };

  const sumTag = document.querySelector('#dl-sum-tag');
  const sumSize = document.querySelector('#dl-sum-size');
  const sumFree = document.querySelector('#dl-sum-free');
  const sumSpace = document.querySelector('#dl-sum-space');
  const resultBox = document.querySelector('#dl-result');

  const selectedChannel = () => {
    const checked = document.querySelector('input[name="dl-channel"]:checked');
    return checked ? checked.value : choices[0].channel;
  };

  const restoreStart = () => {
    if (running || finishedOk) return;
    start.disabled = false;
    start.innerHTML = `${icon('download')}开始下载`;
  };

  /*
   * 空间预估：读官方清单拿全量体积，和目标盘剩余空间对比。
   * 换渠道或换目录都要重算 —— 渠道清单可能不同，目录换盘后剩余空间也变了。
   */
  const refreshEstimate = async () => {
    sumTag.textContent = '统计中…';
    sumSize.textContent = '统计中…';
    sumFree.textContent = '统计中…';
    sumSpace.textContent = '统计中…';
    sumSpace.classList.remove('is-warn', 'is-ok');
    errorBox.textContent = '';
    try {
      const result = await api.servers.downloadEstimate({
        gameId,
        channel: selectedChannel(),
        installDir: dirInput.value.trim(),
      });
      sumTag.textContent = result.version || '未知';
      sumSize.textContent = Number(result.totalBytes)
        ? `约 ${formatSize(result.totalBytes)}${result.storyResources?.count ? `（含可选剧情资源 ${formatSize(result.storyResources.bytes)}）` : ''}`
        : '未知';
      const free = Number(result.freeBytes) || 0;
      const need = Number(result.totalBytes) || 0;
      sumFree.textContent = free ? `${formatSize(free)}` : '读不到磁盘信息';
      if (!free || !need) {
        sumSpace.textContent = '判断不了，先按默认目录继续也可以';
      } else if (need > free) {
        sumSpace.textContent = '不够：请换个安装目录或先清理空间';
        sumSpace.classList.add('is-warn');
      } else {
        sumSpace.textContent = '够用';
        sumSpace.classList.add('is-ok');
      }
      restoreStart();
    } catch (error) {
      sumTag.textContent = '未知';
      sumSize.textContent = '未知';
      sumFree.textContent = '未知';
      sumSpace.textContent = humanError(error);
      sumSpace.classList.add('is-warn');
      errorBox.textContent = humanError(error);
      if (!running && !finishedOk) {
        start.disabled = true;
        start.textContent = '先按提示处理再开始';
      }
    }
  };

  document.querySelectorAll('input[name="dl-channel"]').forEach((input) => {
    input.addEventListener('change', () => {
      document.querySelectorAll('.dl-channel').forEach((node) => node.classList.remove('is-active'));
      input.closest('.dl-channel')?.classList.add('is-active');
      // 换渠道后 job 面板显示的名字也跟着换
      const server = choices.find((item) => item.channel === input.value);
      if (server) {
        job.serverId = server.id;
        job.serverName = server.name;
      }
      // 换区时把默认目录换成该区专属目录（用户没手动改过才动）
      const nextAuto = defaultDownloadDir(game, input.value);
      if (dirInput.value.trim() === autoDir) dirInput.value = nextAuto;
      autoDir = nextAuto;
      refreshEstimate();
    });
  });

  // 打开弹窗先算一遍：默认目录 + 第一个未安装渠道
  refreshEstimate();

  document.querySelector('#dl-browse').addEventListener('click', async () => {
    if (running) return;
    const dir = await api.pick.directory();
    if (!dir) return;
    dirInput.value = dir;
    refreshEstimate();
  });

  document.querySelector('#dl-detect').addEventListener('click', async () => {
    if (running) return;
    const result = await api.games.detect(gameId);
    if (result.ok) {
      toast('已找到已安装的客户端，路径已填进对应服务器', 'success');
      // 主进程已把路径写回服务器并回推状态；这里同步一份，关窗后启动页直接可开始
      await api.getState().then(onState).catch(() => {});
      closeModal();
      // 弹窗开着时 onState 不重绘，检测成功后手动刷一次启动页（变回「开始游戏」）
      render({ preserveScroll: true });
    } else {
      toast(result.error || '没有自动检测到，可以手动选目录后点「开始下载」', 'info');
    }
  });

  pause.addEventListener('click', async () => {
    paused = !paused;
    await api.servers.pauseSophon({ jobId, paused }).catch(() => {});
    pause.textContent = paused ? '继续' : '暂停';
    const phase = document.querySelector('#dl-phase');
    if (phase) phase.textContent = paused ? '已暂停（点继续恢复）' : '恢复中…';
    if (paused) updateDock('已暂停', job.percent, '点任务条恢复窗口');
  });

  const finishClose = () => {
    // onClose（openModal 的回调）里已经负责关窗后重绘，这里只关窗
    closeModal();
  };

  start.addEventListener('click', async () => {
    // 跑完之后这个按钮就是「完成」：关窗并重绘启动页
    if (finishedOk) {
      finishClose();
      return;
    }
    const channel = selectedChannel();
    const installDir = dirInput.value.trim();
    if (!installDir) {
      errorBox.textContent = '请先填写或选择安装目录。';
      return;
    }
    running = true;
    started = true;
    job.started = true;
    cancelled = false;
    job.status = 'running';
    __set_activeSophonJob(job);
    __set_sophonUi({
      restore: () => {
        if (backdrop) backdrop.style.display = '';
        document.body.classList.add('modal-open');
        document.body.classList.remove('sophon-minimized');
        renderTaskDock();
      },
      cancel: () => {
        cancelled = true;
        running = false;
        job.status = 'cancelled';
        api.servers.cancelSophon(jobId).catch(() => {});
        closeModal();
        hideDock();
      },
    });
    renderTaskDock();
    start.disabled = true;
    start.textContent = '正在下载…';
    cancel.style.display = '';
    minimizeBtn.style.display = '';
    pause.style.display = '';
    progress.style.display = 'block';
    errorBox.textContent = '';
    paintStages(0);
    unsubscribe = api.onSophonProgress((event) => {
      if (event.jobId !== jobId) return;
      const total = Number(event.total) || 0;
      const processed = Number(event.processed) || 0;
      /*
       * 优先用主进程给的字节进度。
       * 渠道包（pack）阶段也带 processed/total，但那是「文件个数」，文件大小差
       * 一百倍，按个数算出来的百分比会长时间停在原地；主进程已经按字节算好了
       * percent，直接用，只有老事件没带这个字段时才退回按个数算。
       */
      const explicitPercent = Number(event.percent);
      /*
       * percent 有个约定：-1 表示「总量还不知道」（progress-meter 在 totalBytes<=0 时就这么发）。
       * 只判 Number.isFinite 会把 -1 当成合法值，clamp 成 0，进度条被硬按回起点，
       * 下面按 processed/total 算的回落分支也永远走不到 —— 必须单独排除负数。
       */
      const percent =
        Number.isFinite(explicitPercent) && explicitPercent >= 0
          ? Math.max(0, Math.min(100, explicitPercent))
          : total
            ? Math.min(100, (processed / total) * 100)
            : 0;
      const stage = SOPHON_PHASE_STAGE[event.phase] ?? 2;
      const phases = {
        start: '读取官方清单',
        clean: '清理上次残留的运行时目录',
        scan: '扫描基础客户端文件',
        version: `目标版本 ${event.tag || ''}`,
        manifest: '读取清单与分块索引',
        install: '写入文件',
        download: '下载分块',
        patch: '应用补丁',
        ldiff: '本地补丁修补（省流）',
        link: '硬链接复用文件',
        overlay: '覆盖渠道差异文件',
        pack: '下载渠道差异包',
        done: '完成',
      };
      if (event.tag && sumTag) sumTag.textContent = event.tag;
      const activeStage = percent >= 100 && stage === 2 ? 3 : stage;
      // 弹窗关闭或被替换后只更新后台任务，不碰新窗口的同名控件。
      if (progress?.isConnected) {
        paintStages(activeStage, { percent: event.phase === 'done' ? 100 : percent, phase: event.phase });
        document.querySelector('#dl-phase').textContent = `第 ${activeStage + 1}/${SOPHON_STAGES.length} 步 · ${
          phases[event.phase] || '处理中…'
        }`;
        document.querySelector('#dl-count').textContent = total ? `${processed} / ${total}` : '';
        const dlWrap = document.querySelector('#dl-progress .progress-bar');
        dlWrap?.classList.toggle('indeterminate', !total && event.phase !== 'done');
        document.querySelector('#dl-bar').style.width = `${event.phase === 'done' ? 100 : percent}%`;
        const stats = sophonProgressStats(event);
        document.querySelector('#dl-stats').textContent = stats;
        document.querySelector('#dl-current').textContent = event.current || '';
        dlRowState = paintProgressRows('dl-rows', event, dlRowState);
      }
      updateDock(
        phases[event.phase] || '处理中…',
        event.phase === 'done' ? 100 : percent,
        sophonProgressStats(event, true),
        event.current || '',
        stage
      );
    });

    try {
      const result = await api.servers.downloadGame({ gameId, channel, installDir, jobId });
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
      if (result.cancelled || cancelled) {
        job.status = 'cancelled';
        pruneSophonHistory();
        toast('下载已取消', 'info');
        closeModal();
        hideDock();
        return;
      }
      /*
       * 下载失败：result.error 可能是个没营养的裸字面量（'error' / 'failed' 之类），
       * 直接 throw 出去会被 humanError 兜底翻成可操作的提示；但如果这里先把它
       * 变成一句「下载失败」再拼上原始值，兜底就失效了 —— 所以原样抛。
       */
      if (!result.ok) throw new Error(result.error || '');
      finishedOk = true;
      running = false;
      job.status = 'done';
      job.percent = 100;
      pruneSophonHistory();
      // 最小化到任务面板时完成的：先把窗口恢复出来给用户看结果
      if (document.body.classList.contains('sophon-minimized') && sophonUi) sophonUi.restore();
      hideDock();
      if (cancel) cancel.style.display = 'none';
      if (pause) pause.style.display = 'none';
      if (minimizeBtn) minimizeBtn.style.display = 'none';
      start.disabled = false;
      start.textContent = '完成';
      paintStages(SOPHON_STAGES.length - 1);
      // 结果卡出来时把进度区收口，别停在「处理中…」
      const dlPhaseDone = document.querySelector('#dl-phase');
      if (dlPhaseDone) dlPhaseDone.textContent = `第 ${SOPHON_STAGES.length}/${SOPHON_STAGES.length} 步 · 完成`;
      const dlCountDone = document.querySelector('#dl-count');
      if (dlCountDone) dlCountDone.textContent = '';
      const dlWrapDone = document.querySelector('#dl-progress .progress-bar');
      dlWrapDone?.classList.remove('indeterminate');
      const dlBarDone = document.querySelector('#dl-bar');
      if (dlBarDone) dlBarDone.style.width = '100%';
      if (resultBox) {
        resultBox.hidden = false;
        resultBox.querySelector('#dl-result-grid').innerHTML = [
          { k: '目标版本', v: result.version || '—' },
          { k: '安装目录', v: result.targetRoot || installDir },
          { k: '启动程序', v: result.path || '—' },
        ]
          .map(
            (item) =>
              `<div class="sw-result-item"><span>${esc(item.k)}</span><strong>${esc(item.v)}</strong></div>`
          )
          .join('');
        resultBox.querySelector('#dl-result-note').textContent = '服务器路径已写好，回到启动页就能直接开始游戏。';
      }
      toast(`${game.name} 下载完成`, 'success');
      // 主进程在完成时已 pushState；弹窗开着时 onState 不重绘，这里主动同步一份最新状态
      await api.getState().then(onState).catch(() => {});
    } catch (error) {
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
      running = false;
      /*
       * 出错后这条任务**留在推断面板上**，别一起抹掉。
       *
       * 关键是分清两处状态：
       *   · 启动页那块内联面板读的是 state.task（由主进程进度事件写入）；
       *   · 弹窗能不能再叫回来，看的是 sophonJobs 里还有没有这条。
       * 以前 pruneSophonHistory() 只保留最近两条「已结束」的，出错这条会被裁掉；
       * 再加上关窗后没有任何入口，用户想回来看错在哪、想重试都找不到地方
       * （2026-12-07 报的「关掉后没对应的地方打开和显示」）。
       * 这里给这条挂上 error 标记，并保证它不被裁掉。
       */
      job.error = true;
      /*
       * 出错这一单必须从「在跑」状态里退出来，否则它同时占着两处：
       *   · sophonJobs 里还是 running → 下次点下载被判 busy；
       *   · activeSophonJob 还指着它 → busy 判断优先取它，更躲不掉。
       * 两步都复位，用户才能立刻重新开一单。
       */
      if (activeSophonJob === job) __set_activeSophonJob(null);
      job.status = cancelled ? 'cancelled' : 'error';
      /*
       * 启动页那块内联面板读的是 state.task，而它只由主进程进度事件写入 ——
       * 失败时主进程通常不会再发进度帧，所以这里必须自己写一条，
       * 否则「关掉之后启动页什么都没留下」。
       * label 用一句人话，点面板会走 openTaskDetail() 把窗口叫回来。
       */
      setTaskState({
        kind: 'download',
        jobId,
        gameId,
        serverId: job.serverId,
        gameName: game.name,
        serverName: job.serverName,
        mode: 'download',
        label: cancelled ? '任务已取消' : '点这里看原因并重试',
        percent: Math.max(0, Math.min(100, Number(job.percent) || 0)),
        // 'error' / 'cancelled' 让 taskPhaseTitle 顶行显示「下载失败 / 已取消」，
        // 而不是和 label 打架的「进行中」
        phase: cancelled ? 'cancelled' : 'error',
        stats: '',
      });
      renderTaskDock();
      // 最小化状态下出错的：先恢复窗口，错误信息才看得见
      if (document.body.classList.contains('sophon-minimized') && sophonUi) sophonUi.restore();
      // 保住「出错这一条」—— 只裁掉更早的历史
      const endedNow = sophonJobs.filter((item) => ['done', 'error', 'cancelled'].includes(item.status));
      if (endedNow.length > 2 && endedNow.includes(job)) {
        const drop = new Set(endedNow.filter((item) => item !== job).slice(0, endedNow.length - 2));
        __set_sophonJobs(sophonJobs.filter((item) => !drop.has(item)));
      }
      if (cancelled) {
        toast('下载已取消', 'info');
        closeModal();
        return;
      }
      /*
       * 失败信息分两层写：
       *   第一层是 humanError 翻过的人话（用户看这个）；
       *   第二层是原始 message，折叠在下面 —— 用户反馈「下载失败，error」时
       *   我们手上什么线索都没有，只能来回问。留着原文，他截图就有信息了。
       *
       * 两层都为空时不再显示裸 error（humanError 已经兜底）。
       */
      const friendly = humanError(error);
      const raw = String((error && error.message) || error || '')
        .replace(/^Error invoking remote method '[^']+':\s*/i, '')
        .replace(/^Error:\s*/i, '')
        .trim();
      errorBox.textContent = friendly;
      if (raw && raw !== friendly && !/^error$/i.test(raw)) {
        const detail = document.createElement('details');
        detail.className = 'dl-error-detail';
        const summary = document.createElement('summary');
        summary.textContent = '技术细节（反馈问题时可以附上）';
        const pre = document.createElement('code');
        pre.textContent = raw.slice(0, 800);
        detail.append(summary, pre);
        errorBox.append(detail);
      }
      job.error = friendly;
      start.disabled = false;
      start.innerHTML = `${icon('download')}重新开始`;
      cancel.style.display = 'none';
      pause.style.display = 'none';
      minimizeBtn.style.display = 'none';
    }
  });
}

export function formatSize(bytes) {
  const value = Number(bytes) || 0;
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(1)} GB`;
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(0)} MB`;
  return `${Math.max(0, Math.round(value / 1024))} KB`;
}

/** 速度：0 表示算不出来，返回空串（界面上整段不显示，绝不写「0 B/s」）。
 *
 * 名字必须和 src/services/update.js 的 formatSpeed 区分开：那个是启动器自更新
 * 进度条用的（保留 1 位小数、只到 MB），这个给任务面板三行子任务用。
 * 视图脚本是普通 <script> 顺序加载、函数声明提升到全局，叫同一个名字时
 * 后加载的 modals.js 会把 update.js 那份覆盖掉 —— 自更新的速度文案会跟着变。
 */
export function formatSpeedText(bytesPerSec) {
  const value = Number(bytesPerSec) || 0;
  if (value <= 0) return '';
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(2)} MB/s`;
  if (value >= 1024) return `${(value / 1024).toFixed(0)} KB/s`;
  return `${Math.round(value)} B/s`;
}

/** 剩余时间：0 表示未知，返回空串。 */
export function formatEta(seconds) {
  const value = Number(seconds) || 0;
  if (value <= 0) return '';
  const hours = Math.floor(value / 3600);
  const minutes = Math.floor((value % 3600) / 60);
  const secs = Math.round(value % 60);
  const pad = (n) => String(n).padStart(2, '0');
  return hours > 0 ? `${pad(hours)}:${pad(minutes)}:${pad(secs)}` : `${pad(minutes)}:${pad(secs)}`;
}

/*
 * 三行子任务（下载 / 安装 / 校验）的渲染。
 *
 * 数据从主进程事件里读：bytesPerSec / etaSeconds 由 progress-meter 算好塞进来，
 * 这里只负责显示，绝不在界面重复采样 —— 界面拿到事件的间隔不稳定，算出来的速度会跳。
 *
 * 每行的语义：
 *   下载 ← download 阶段的 netBytes（真下网量；bytesDone 含复用/硬链接，会虚高）
 *   安装 ← install 阶段的 bytesDone（已写入目标目录的字节）
 *   校验 ← verify 阶段的 bytesDone（逐文件 md5 的已校验量）
 * 该行这一轮没出现过就整行隐藏，不摆一行 0 B 占位。
 */
export function paintProgressRows(rootId, event, state = {}) {
  const root = document.querySelector(`#${rootId}`);
  if (!root) return state;
  const rows = root.querySelectorAll('.progress-row');
  if (!rows.length) return state;
  const seen = { ...(state.seen || {}) };
  const phase = String(event?.phase || '');
  const fmt = (bytes) => (Number(bytes) > 0 ? formatSize(bytes) : '');
  const pair = (done, total) => {
    const a = fmt(done);
    const b = fmt(total);
    if (a && b) return `${a} / ${b}`;
    return a || (b ? `0 KB / ${b}` : '');
  };
  const current = {
    speed: formatSpeedText(event?.bytesPerSec),
    eta: formatEta(event?.etaSeconds),
  };
  const values = {
    // link 也算「取文件」：终末地渠道包命中同机另一份安装时走硬链接复用，
    // 用户看到的语义就是「不用再下了」，归到下载那一行最不容易误解。
    download:
      phase === 'download' || phase === 'ldiff' || phase === 'link'
        ? pair(Number(event?.netBytes) || Number(event?.bytesDone) || 0, event?.totalBytes)
        : '',
    install: phase === 'install' || phase === 'patch' ? pair(event?.bytesDone, event?.totalBytes) : '',
    // 校验量优先读 verifiedBytes（sophon 随 install 事件一起发）；没有这个字段但
    // 阶段本身就是 verify 的（终末地渠道包走 md5 比对），就退回用 bytesDone。
    verify:
      Number(event?.verifiedBytes) > 0
        ? pair(event?.verifiedBytes, event?.totalBytes)
        : phase === 'verify'
          ? pair(event?.bytesDone, event?.totalBytes)
          : '',
  };
  for (const [key, value] of Object.entries(values)) {
    if (value) seen[key] = value;
  }
  const activeKey = phase === 'verify' ? 'verify' : phase === 'install' || phase === 'patch' ? 'install' : phase === 'download' || phase === 'ldiff' || phase === 'link' ? 'download' : '';
  let any = false;
  for (const row of rows) {
    const key = row.dataset.row;
    const value = seen[key] || '';
    row.hidden = !value;
    if (!value) continue;
    any = true;
    row.classList.toggle('is-active', key === activeKey);
    row.classList.toggle('is-idle', key !== activeKey && !!activeKey);
    const valueEl = row.querySelector('.pr-value');
    if (valueEl) valueEl.textContent = value;
    const speedEl = row.querySelector('.pr-speed');
    if (speedEl) {
      // 速度只挂在正在跑的那一行上：三行同时显示速度会让人以为是三个独立任务
      const showSpeed = key === activeKey && current.speed;
      speedEl.textContent = showSpeed ? `${current.speed}${current.eta ? ` · 剩 ${current.eta}` : ''}` : '';
    }
  }
  root.hidden = !any;
  return { ...state, seen };
}


/*
 * 硬链接安装 / 更新的阶段表。
 *
 * 任务坞和弹窗共用这一份：以前两处各写一套文案（「写入文件」对「处理中…」），
 * 用户在弹窗里看到的和缩到角落时看到的不是同一句话，会以为任务被换掉了。
 */
export const SOPHON_STAGES = [
  { key: 'manifest', label: '读清单' },
  { key: 'ldiff', label: '补丁修补' },
  { key: 'write', label: '写入 / 下载' },
  { key: 'verify', label: '校验收尾' },
  { key: 'done', label: '完成' },
];

/** 主进程推的 phase → 阶段下标。B服 走的 'link' 也是纯硬链接复用，归到写入阶段。 */
export const SOPHON_PHASE_STAGE = {
  start: 0,
  // 清理上次残留目录、扫描基础客户端，都属于「读清单」这一步的准备期
  clean: 0,
  scan: 0,
  version: 0,
  manifest: 0,
  // 终末地 / 明日方舟生成运行时：先补缺的渠道包，再硬链接、再覆盖差异文件 —— 都算「写入 / 下载」
  pack: 2,
  ldiff: 1,
  install: 2,
  download: 2,
  patch: 2,
  link: 2,
  // 硬链接完再把渠道差异文件盖上去（终末地 / 明日方舟的运行时生成）
  overlay: 2,
  done: 4,
};

/** 阶段下标 → 「第 N/5 步 · 阶段名」，弹窗与任务坞都从这里取。 */
export function sophonStageText(index) {
  const clamped = Math.max(0, Math.min(SOPHON_STAGES.length - 1, Number(index) || 0));
  return `第 ${clamped + 1}/${SOPHON_STAGES.length} 步 · ${SOPHON_STAGES[clamped].label}`;
}

/**
 * 进度事件 → 一行数字。
 *
 * ldiff 阶段没有 linked / bytesDone，套统一模板会显示成「硬链接 0 · 下载 0 · 0 B」，
 * 看着像卡死；这里单独给它一句「已修补 N 个 · 省流 X」。
 */
export function sophonProgressStats(event, compact = false) {
  if (!event) return '';
  if (event.phase === 'ldiff') {
    // 任务坞里前面已经有「第 2/5 步 · 补丁修补」，再带一次前缀就成了复读
    const head = compact ? '' : '本地补丁修补：';
    return `${head}已修补 ${event.applied || 0} 个 · 省流 ${formatSize(event.saveBytes || 0)}${
      event.failed ? ` · ${event.failed} 个改用下载` : ''
    }`;
  }
  if (event.phase === 'done') return '';
  /*
   * 渠道包（pack）不是硬链接，套统一模板就成了「硬链接 0 · 下载 0 · 0 KB / 0 KB」，
   * 明明在下东西却处处是 0。这一步单独给一句：下了几个文件、走到多少字节。
   */
  if (event.phase === 'pack') {
    const files = Number(event.downloaded) || 0;
    const done = formatSize(event.bytesDone);
    const total = Number(event.totalBytes) ? formatSize(event.totalBytes) : '';
    return `已下载 ${files} 个文件 · ${done}${total ? ` / ${total}` : ''}`;
  }
  /*
   * 分块组装阶段单独给一句。
   *
   * bytesDone 是「已就位的字节」，含跳过 / 硬链接 / 从旧版本复用，分母是全量体积——
   * 一次 2 GB 的更新也会显示成「… / 140 GB」，看着像在下整个游戏。netBytes 才是
   * 这次真正从网络下来的量，两个数并排摆出来，「到底下了多少」一眼能看清。
   */
  if (event.phase === 'download') {
    const parts = [
      `本次下载 ${formatSize(event.netBytes || 0)}`,
      `已就位 ${formatSize(event.bytesDone)} / ${formatSize(event.totalBytes)}`,
    ];
    if (Number(event.reusedChunks)) parts.push(`复用旧分块 ${event.reusedChunks} 块`);
    return parts.join(' · ');
  }
  /*
   * 硬链接 / 覆盖这两步只报「几个文件」，没有字节数。
   * 以前统一模板会补一句「0 KB / 0 KB」，明明在跑却像卡死；
   * 没有字节数据就干脆不显示这一段。
   */
  const parts = [`硬链接 ${event.linked || 0}`, `下载 ${event.downloaded || 0}`];
  if (Number(event.totalBytes) || Number(event.bytesDone)) {
    parts.push(`${formatSize(event.bytesDone)} / ${formatSize(event.totalBytes)}`);
  }
  if (Number(event.netBytes) > 0) parts.push(`本次下载 ${formatSize(event.netBytes)}`);
  return parts.join(' · ');
}

/*
 * 任务弹窗的「最小化 / 恢复」。
 *
 * 以前最小化只是把 backdrop 设成 display:none。只要中途打开任何别的弹窗
 * （openModal 会直接清空 #modal-root），任务弹窗的 DOM 就被销毁了；
 * 再点任务坞条目只会给 body 加一个 modal-open —— 界面灰着、什么也没有，
 * 于是「点任务条再也回不到硬链接界面」。
 * 现在最小化时把整块 DOM 拔出来存着，恢复时原样挂回去：
 * 进度条、阶段条、事件监听、滚动位置都还在。
 */
export let hiddenTaskModal = null;
/**
 * 任务弹窗自己的 onClose。
 *
 * 恢复时要把它一起装回去：中途用户可能开过设置别的弹窗，modalOnClose 已经被
 * 那个弹窗接管了。只把 DOM 挂回来而不管它，关任务窗时会去跑别人的关闭回调。
 */
export let hiddenTaskModalClose = null;

/** 把任务弹窗从 DOM 里拔下来存好（不是删掉），留着自己能原样挂回去。 */
export function stashTaskModal(backdrop) {
  if (!backdrop || !backdrop.parentNode) return;
  backdrop.parentNode.removeChild(backdrop);
  hiddenTaskModal = backdrop;
  if (!dom.modalRoot.querySelector('.modal-backdrop')) {
    document.body.classList.remove('modal-open');
  }
}

/**
 * 把收起来的任务弹窗挂回前台。返回是否真的挂回去了。
 *
 * 先清空 #modal-root：这时用户可能正开着别的弹窗（设置 / 确认框），
 * 他点任务条就是要回到任务界面，旧的留在下面只会叠成两层。
 */
export function restoreTaskModal() {
  const node = hiddenTaskModal;
  if (!node) return false;
  hiddenTaskModal = null;
  dom.modalRoot.innerHTML = '';
  dom.modalRoot.appendChild(node);
  __set_modalOnClose(hiddenTaskModalClose || null);
  hiddenTaskModalClose = null;
  document.body.classList.add('modal-open');
  document.body.classList.remove('sophon-minimized');
  renderTaskDock();
  return true;
}

/**
 * 任务弹窗的关闭守卫：跑着的时候被关窗，先把 DOM 收进任务坞。
 * closeModal() 会调它，返回真表示「这次关窗已经被拦成了最小化」。
 */
export let taskModalGuard = null;

/** 丢掉收起来的任务弹窗（任务被停止 / 已结束时用，避免留着僵尸节点）。 */
export function dropStashedTaskModal() {
  hiddenTaskModal = null;
  hiddenTaskModalClose = null;
  taskModalGuard = null;
}

export function renderTaskDock() {
  /*
   * 原来的「任务坞」已经撤掉，
   * 中间那版右下角回弹胶囊（#task-pill）也按「都统一用面板」一起撤了。
   *
   * 现在唯一的进度出口是启动页「开始游戏」按钮上方那一块（#start-dock-task-host），
   * 由 app.js 的 updateTaskPanel() 负责画；它本身就是按钮，点开是原来的详情弹窗。
   *
   * 这个函数保留成转发，是因为调用点散布在几个视图文件里，一起删容易留漏网引用；
   * 转发到 updateTaskPanel 就等同于「该刷新的地方还是刷新」，不会再有第二处 UI。
   */
  if (typeof updateTaskPanel === 'function') updateTaskPanel();
}

/**
 * 只刷新某一条任务的进度文字与进度条，不重建结构。
 *
 * 坞没了之后没有列表可 patch，保留空壳是为了不动那些调用点。
 */
export function patchTaskDockJob() {
  // 任务坞已移除（见 renderTaskDock 的注释），这里跟着变成空壳。
  return false;
}

/** 结束态的历史只留最近两条，否则坞会越堆越长。 */export function pruneSophonHistory() {
  const ended = sophonJobs.filter((job) =>
    ['done', 'error', 'cancelled'].includes(job.status)
  );
  if (ended.length <= 2) return;
  const dropped = new Set(ended.slice(0, ended.length - 2));
  __set_sophonJobs(sophonJobs.filter((job) => !dropped.has(job)));
}

export function startNextSophonJob() {
  if (activeSophonJob) return;
  const next = sophonJobs.find((job) => job.status === 'queued');
  if (!next) {
    renderTaskDock();
    return;
  }
  __set_sophonJobs(sophonJobs.filter((job) => job !== next));
  setTimeout(() => openSophonModal(next.gameId, next.serverId, next.mode, { autoStart: true }), 450);
}

export function openSophonModal(gameId, serverId, mode = 'prepare', options = {}) {
  const game = state.games.find((item) => item.id === gameId);
  const server = game && (game.servers || []).find((item) => item.id === serverId);
  if (!game || !server) return;
  const isUpdate = mode === 'update';
  const jobId = `sophon-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  /*
   * 生成中不再允许再开一个（以前是往后排队）。
   *
   * 排队这个设计在「硬链接」这种一跑几十分钟、又要占着客户端目录的操作上只会
   * 让人误会：点下去以为又要开始了，实际在后面排队，界面还停在原地。
   * 现在直接拦住，并把正在跑的那个界面捧回前台 —— 想看进度、想停，都在那一屏里。
   */
  if (!options.job) {
    const busy = activeSophonJob || sophonJobs.find((item) => ['starting', 'running'].includes(item.status));
    if (busy) {
      const same = busy.gameId === gameId && busy.serverId === serverId;
      if (same) restoreTaskModal();
      toast(
        same
          ? `${server.name} 正在生成，这一屏已经给你调回来了`
          : `「${busy.serverName}」正在生成，等它跑完再开下一个`,
        'info'
      );
      return;
    }
  }
  // 新任务开始：把上一次收在坞里的旧弹窗丢掉，免得点任务条时挂回来的是上一单的界面
  dropStashedTaskModal();
  const job = {
    id: jobId,
    gameId,
    serverId,
    gameName: game.name,
    serverName: server.name,
    mode,
    status: 'starting',
    percent: 0,
    phase: '准备中…',
    stats: '',
  };
  sophonJobs.push(job);
  renderTaskDock();
  let running = false;
  let cancelled = false;
  // 跑成功之后按钮会变成「完成」，finally 里不能再用「重新尝试」把它改回去
  let finishedOk = false;
  let unsubscribe = null;

  const html = `
    <div class="modal-backdrop" data-backdrop>
      <div class="modal modal-sophon" role="dialog" aria-modal="true">
        <div class="modal-head">
          <div>
            <h2>${isUpdate ? '更新' : '硬链接安装'} ${esc(server.name)} 客户端</h2>
            <p>${esc(game.name)} · ${isUpdate ? '检查并安装官方更新' : '以你已安装的客户端为源，硬链接相同文件，只下载差异分块'}</p>
          </div>
          <div class="modal-head-actions">
            <button class="modal-close" id="sophon-minimize" style="display:none" title="最小化">−</button>
            <button class="modal-close" data-close title="关闭">${icon('x')}</button>
          </div>
        </div>
        <div class="modal-body">
          <p class="sw-note">${icon('info', 'xs')}<span>${
            isUpdate
              ? '只下载和当前版本不一样的分块，其余文件就地校验保留。'
              : '内容相同的文件直接复用，只下载差异分块。'
          }</span></p>
          <details class="sw-note-more">
            <summary>这一步具体会做什么</summary>
            <p>${
              isUpdate
                ? '会对现有客户端逐文件校验，只下载版本不同或缺失的分块；官方清单之外的删除项不会动。有本地补丁的渠道会先就地修补，再补齐剩下的分块。'
                : '先和你已有的客户端逐文件比较：完全相同的文件建立硬链接复用，只下载不同或缺失的分块，所以实际新增占用通常远小于客户端总体积。'
            }整个过程都要保持游戏关闭。</p>
          </details>
          <div class="sw-sum">
            <div class="sw-sum-row">
              <span class="sw-sum-k">目标版本</span>
              <span class="sw-sum-v" id="sw-sum-tag">读清单后确定</span>
            </div>
            <div class="sw-sum-row">
              <span class="sw-sum-k">可复用上限</span>
              <span class="sw-sum-v" id="sw-sum-reuse">统计中…</span>
            </div>
            <div class="sw-sum-row">
              <span class="sw-sum-k">目标盘剩余</span>
              <span class="sw-sum-v" id="sw-sum-free">统计中…</span>
            </div>
            <div class="sw-sum-row">
              <span class="sw-sum-k">空间判断</span>
              <span class="sw-sum-v" id="sw-sum-space">统计中…</span>
            </div>
            <p class="sw-sum-hint" id="sw-sum-hint">
              要下载多少得等读完官方清单才知道，进度区会边跑边显示；「可复用上限」是基础客户端的体积，内容一致的部分不用再下一遍。
            </p>
          </div>
          <div class="sophon-target">
            <span>目标目录</span>
            <code id="sophon-target-dir">正在确定…</code>
            <button type="button" class="btn btn-ghost btn-sm" id="sophon-pick-dir" title="选一个目录当运行时根目录，启动器会在里面按 游戏\\渠道 建子目录">选择目录</button>
          </div>
          <ol class="sw-stages" id="sophon-stages">
            ${SOPHON_STAGES.map(
              (stage, index) => `
              <li class="sw-stage" data-index="${index}">
                <span class="sw-stage-dot">${index + 1}</span>
                <span class="sw-stage-label">${esc(stage.label)}</span>
                <span class="sw-stage-bar"><i></i></span>
                <span class="sw-stage-value"></span>
              </li>`
            ).join('')}
          </ol>
          <div class="link-progress" id="sophon-progress" style="display:none">
            <div class="link-progress-head">
              <strong id="sophon-phase">准备中…</strong>
              <span id="sophon-count"></span>
            </div>
            <div class="progress-bar" id="sophon-bar-wrap"><span id="sophon-bar" style="width:0%"></span></div>
            <!-- 三行子任务：下载 / 安装 / 校验 各自一行，和官方启动器的进度面板同形 -->
            <div class="progress-rows" id="sophon-rows" hidden>
              <div class="progress-row" data-row="download">
                <span class="pr-icon">↓</span>
                <span class="pr-label">下载</span>
                <span class="pr-value"></span>
                <span class="pr-speed"></span>
              </div>
              <div class="progress-row" data-row="install">
                <span class="pr-icon">📦</span>
                <span class="pr-label">安装</span>
                <span class="pr-value"></span>
                <span class="pr-speed"></span>
              </div>
              <div class="progress-row" data-row="verify">
                <span class="pr-icon">✓</span>
                <span class="pr-label">校验</span>
                <span class="pr-value"></span>
                <span class="pr-speed"></span>
              </div>
            </div>
            <div class="link-progress-meta">
              <span id="sophon-stats"></span>
              <span id="sophon-current"></span>
            </div>
          </div>
          <p class="sw-ldiff" id="sophon-ldiff" hidden></p>
          <div class="sw-result" id="sophon-result" hidden>
            <strong class="sw-result-title" id="sophon-result-title">已完成</strong>
            <div class="sw-result-grid" id="sophon-result-grid"></div>
            <p class="sw-result-note" id="sophon-result-note"></p>
          </div>
          <div class="field-error" id="sophon-error"></div>
        </div>
        <div class="modal-foot">
          <button class="btn btn-ghost" data-close>关闭</button>
          <button class="btn btn-ghost" id="sophon-pause" style="display:none">暂停</button>
          <button class="btn btn-ghost" id="sophon-cancel" style="display:none">停止</button>
          <button class="btn btn-ghost" id="sophon-force" style="display:none" title="两个渠道不是同一份包体，正常路径不允许硬链接；只有确认要拿源渠道的文件先铺一份时才点这里">仍然强制生成</button>
          <button class="btn btn-primary" id="sophon-start">${icon(isUpdate ? 'refresh' : 'download')}${isUpdate ? '开始更新' : '开始硬链接安装'}</button>
        </div>
      </div>
    </div>`;

  /* 关窗回调单独拿个名字：任务收进任务坞再从任务条挂回来时，要把它一起装回去 */
  const taskOnClose = () => {
    if (running) {
      /*
       * 跑着的时候关窗 = 收进任务坞继续跑，和下载弹窗同一套语义。
       * 以前这里是「关窗即取消」：误点一下 ✕ 几十秒的硬链接就白做了，
       * 而且任务条上再也点不回这个界面。真要停，界面里有「停止」。
       */
      minimizeTask();
    } else {
      /*
       * 还没点「开始」就关窗：这条任务压根没跑，直接丢掉。
       * 否则它以 status='starting' 的僵尸身份留在 sophonJobs 里，把后面所有
       * 硬链接弹窗的忙守卫全卡死，只能大退清内存才能再开（2026-11-29 报障）。
       */
      let droppedNotStarted = false;
      if (job.status === 'starting') {
        __set_sophonJobs(sophonJobs.filter((item) => item !== job));
        droppedNotStarted = true;
      }
      // 完成 / 失败的那一条留在坞里，用户回头看还能点回来
      pruneSophonHistory();
      renderTaskDock();
      // 丢掉的这一条不占着队列，放行后面排队的任务
      if (droppedNotStarted) startNextSophonJob();
    }
    // 队列在「完成」时没有被放行（那时窗口还开着看结果），关窗这一步才轮到下一个
    if (finishedOk) startNextSophonJob();
  };
  openModal(html, {
    onClose: taskOnClose,
    onBackdrop: () => {
      if (running) minimizeTask();
      else closeModal();
    },
  });

  const start = document.querySelector('#sophon-start');
  const cancel = document.querySelector('#sophon-cancel');
  const progress = document.querySelector('#sophon-progress');
  const errorBox = document.querySelector('#sophon-error');
  const minimize = document.querySelector('#sophon-minimize');
  const pause = document.querySelector('#sophon-pause');
  const forceBtn = document.querySelector('#sophon-force');
  let paused = false;
  let selectedRuntimeRoot = '';
  /*
   * 跨批次强制生成（目前只有白银之城会给出 canGenerate=false）。
   * 只有用户在这里额外点过一次「仍然强制生成」才置 true —— 默认路径不许绕过护栏。
   */
  let forceMode = false;
  const backdrop = document.querySelector('.modal-backdrop');

  const hideDock = () => {
    if (activeSophonJob === job) __set_activeSophonJob(null);
    __set_sophonUi(null);
    taskModalGuard = null;
    document.body.classList.remove('sophon-minimized');
    // 任务收尾后就是一张普通弹窗，遮罩恢复拦截点击
    if (backdrop) backdrop.classList.remove('sophon-running-backdrop');
    renderTaskDock();
  };

  // 跑着的时候被关窗（✕ / Esc / 点遮罩）→ 收进任务坞，而不是把界面销毁
  taskModalGuard = () => {
    if (!running || !backdrop || !dom.modalRoot.contains(backdrop)) return false;
    hiddenTaskModalClose = taskOnClose;
    stashTaskModal(backdrop);
    return true;
  };

  const minimizeTask = () => {
    if (!running) return;
    // 整块 DOM 拔下来存着：中途开别的弹窗也不会把它冲掉，点任务条能原样挂回去
    hiddenTaskModalClose = taskOnClose;
    stashTaskModal(backdrop);
    document.body.classList.add('sophon-minimized');
    job.status = 'running';
    __set_activeSophonJob(job);
    renderTaskDock();
    __set_sophonUi({
      restore: () => {
        restoreTaskModal();
      },
      cancel: () => {
        cancelled = true;
        running = false;
        job.status = 'cancelled';
        api.servers.cancelSophon(jobId).catch(() => {});
        dropStashedTaskModal();
        closeModal();
        hideDock();
        pruneSophonHistory();
        startNextSophonJob();
      },
    });
  };

  const updateDock = (phaseLabel, percent, stats, current, stage) => {
    job.phase = phaseLabel;
    job.percent = Math.max(0, Math.min(100, percent));
    job.stats = stats;
    job.current = current || '';
    // stage 只在真正拿到进度事件时写，暂停 / 排队这类状态不该把阶段条往回退
    if (stage !== undefined) job.stage = stage;
    if (activeSophonJob === job) renderTaskDock();
  };

  minimize.addEventListener('click', minimizeTask);

  // 开始按钮带了图标，恢复默认态必须还原 innerHTML，直接写 textContent 会把图标弄丢
  const startIdleHtml = start.innerHTML;
  const restoreStart = () => {
    if (running || finishedOk) return;
    start.disabled = false;
    start.innerHTML = startIdleHtml;
  };

  /* 阶段条：只往前走，不往回退。中途重试也从当前阶段继续，免得看着像回到原点。 */
  const stageBox = document.querySelector('#sophon-stages');
  const stageNodes = stageBox ? [...stageBox.querySelectorAll('.sw-stage')] : [];
  /* 每一步自己的进度：切到下一步时那条从 0 起走，上一步则停在 100% 并打勾 */
  const stagePercent = SOPHON_STAGES.map(() => 0);
  const stagePhase = SOPHON_STAGES.map(() => '');
  let stageIndex = -1;
  let ldiffSeen = false;
  // 三行子任务（下载 / 安装 / 校验）的「已经显示过」记忆，跨事件保持
  let progressRowState = {};

  const paintStageBars = () => {
    stageNodes.forEach((node, i) => {
      const fill = node.querySelector('.sw-stage-bar i');
      const value = node.querySelector('.sw-stage-value');
      const percent = Math.max(0, Math.min(100, stagePercent[i] || 0));
      if (fill) fill.style.width = `${percent}%`;
      if (value) {
        value.textContent = percent >= 100 ? '100%' : percent > 0 ? `${percent.toFixed(0)}%` : '';
      }
      node.classList.toggle('has-progress', percent > 0);
    });
  };

  const paintStages = (index, progress) => {
    if (!stageBox) return;
    if (index >= 0) {
      stageIndex = Math.max(stageIndex, index);
      if (progress) {
        // 同一步里换了个子阶段（硬链接完开始覆盖渠道文件）就把这条从 0 重走
        if (progress.phase && progress.phase !== stagePhase[stageIndex]) {
          stagePhase[stageIndex] = progress.phase;
          stagePercent[stageIndex] = 0;
        }
        const value = Number(progress.percent) || 0;
        stagePercent[stageIndex] = Math.max(stagePercent[stageIndex], Math.min(100, value));
      }
    }
    const finishedAll = stageIndex >= SOPHON_STAGES.length - 1;
    stageNodes.forEach((node, i) => {
      const isDone = finishedAll || i < stageIndex;
      // 走到写入阶段还没见过 ldiff 事件，说明这个渠道没有本地补丁，第 2 步标成「跳过」而不是让它一直空着
      const isSkipped = !ldiffSeen && i === 1 && stageIndex > 1;
      node.classList.toggle('is-done', isDone && !isSkipped);
      node.classList.toggle('is-active', !finishedAll && i === stageIndex);
      node.classList.toggle('is-skipped', isSkipped);
      node.querySelector('.sw-stage-dot').textContent = isDone && !isSkipped ? '✓' : String(i + 1);
      node.querySelector('.sw-stage-label').textContent = isSkipped
        ? `${SOPHON_STAGES[i].label}（跳过）`
        : SOPHON_STAGES[i].label;
      if (isDone || isSkipped) stagePercent[i] = 100;
    });
    paintStageBars();
  };

  const sumTag = document.querySelector('#sw-sum-tag');
  const sumReuse = document.querySelector('#sw-sum-reuse');
  const sumFree = document.querySelector('#sw-sum-free');
  const sumSpace = document.querySelector('#sw-sum-space');
  const ldiffLine = document.querySelector('#sophon-ldiff');
  const resultBox = document.querySelector('#sophon-result');

  /*
   * 结果卡：把「省了多少、哪些没走补丁」摆出来。
   *
   * 主进程只回数量（applied / failed / downloaded），没有失败文件的路径清单，
   * 所以这里如实写「N 个改用下载」，不假装能列出文件名。
   */
  const showResult = (result) => {
    if (!resultBox) return;
    const ldiff = result.ldiff || null;
    const items = [
      { k: '目标版本', v: result.tag || '—' },
      { k: '硬链接复用', v: `${result.linked || 0} 个文件` },
      { k: '实际下载', v: `${result.downloaded || 0} 个文件` },
    ];
    if (ldiff && ldiff.applied > 0) {
      items.push({ k: '本地补丁修补', v: `${ldiff.applied} 个 · 省流 ${formatSize(ldiff.saveBytes || 0)}` });
    }
    resultBox.querySelector('#sophon-result-title').textContent = isUpdate ? '更新完成' : '生成完成';
    resultBox.querySelector('#sophon-result-grid').innerHTML = items
      .map(
        (item) =>
          `<div class="sw-result-item"><span>${esc(item.k)}</span><strong>${esc(item.v)}</strong></div>`
      )
      .join('');
    const notes = [];
    if (result.targetRoot) notes.push(`目录：${result.targetRoot}`);
    if (ldiff && ldiff.failed) {
      notes.push(`${ldiff.failed} 个文件的补丁没能应用（可能被占用或校验不通过），已改走下载补齐。`);
    }
    if (result.directBase) {
      notes.push('官服直接用你自己的官方客户端，没有再生成一份副本。');
    } else if (result.packDownloaded) {
      notes.push('这次顺带补下了这个渠道的渠道包，下次切过来就不用再下了。');
    } else if (!ldiff) {
      notes.push('这次没有走本地补丁（这个渠道没有启用，或没有对应的旧版本补丁），全部按分块校验补齐。');
    }
    resultBox.querySelector('#sophon-result-note').textContent = notes.join(' ');
    resultBox.hidden = false;
  };

  /*
   * 结论卡：安装前先回答四个问题 —— 装哪个版本、能复用多少、目标盘还剩多少、够不够。
   *
   * 数据全部来自 prepareSophon 的 estimate 分支（freeBytes / baseBytes / drive / partial）。
   * 那个分支不返回「这次要下载多少字节」，所以这里不编数字：复用上限用基础客户端体积
   * 表述，下载量交给进度区边跑边显示。
   */
  const refreshEstimate = async () => {
    if (!sumReuse) return;
    sumReuse.textContent = '统计中…';
    sumFree.textContent = '统计中…';
    sumSpace.textContent = '统计中…';
    sumSpace.classList.remove('is-warn', 'is-ok');
    try {
      const result = await api.servers.prepareSophon({
        gameId,
        serverId,
        estimate: true,
        runtimeRoot: selectedRuntimeRoot || undefined,
      });
      if (!result || !result.ok) {
        const reason = (result && result.error) || '拿不到空间信息';
        sumReuse.textContent = '未知';
        sumFree.textContent = '未知';
        sumSpace.textContent = reason;
        sumSpace.classList.add('is-warn');
        // 这些前置条件（基础客户端、同盘运行时）不满足时真跑也会立刻失败，不如当场拦住
        if (errorBox) errorBox.textContent = reason;
        if (!running && !finishedOk) {
          start.disabled = true;
          start.textContent = '先按提示处理再开始';
        }
        return;
      }
      if (result.targetRoot) {
        const label = document.querySelector('#sophon-target-dir');
        if (label) label.textContent = result.targetRoot;
      }
      /*
       * 后端明确说「这两个渠道不是同一份包体，不能直接生成」时，界面不能装作没事：
       * 以前这里只读 freeBytes / baseBytes，白银之城跨批次（官服 20261209 / B服 20261128 /
       * 国际服 20261212）照样显示「够用」并且按钮可点，点下去才在进度里报错。
       * 现在把拦截原因原样放到结论卡和错误行里，按钮改成不可点；
       * 真想拿源渠道的文件先铺一份，得再点一次旁边的「仍然强制生成」（带 force=true）。
       */
      if (result.canGenerate === false) {
        const reason = result.reason || '两个渠道不是同一份包体，不能直接硬链接生成';
        const reusable = Number(result.baseBytes) || 0;
        sumReuse.textContent = reusable ? `约 ${formatSize(reusable)}` : '没有可复用的基础客户端';
        sumFree.textContent = '—';
        sumSpace.textContent = '批次不同，不能直接生成';
        sumSpace.classList.add('is-warn');
        if (errorBox) errorBox.textContent = reason;
        if (!running && !finishedOk) {
          start.disabled = true;
          start.textContent = '批次不同，不能直接生成';
        }
        if (forceBtn) forceBtn.style.display = '';
        return;
      }
      const free = Number(result.freeBytes) || 0;
      const base = Number(result.baseBytes) || 0;
      /*
       * copyBytes 是「真正要写盘的那部分」，只有 terminal（终末地单工作目录）那条链路会给。
       * 基础客户端 67GB 里 62GB 是只读资源，硬链接过去不占额外空间，真正落盘的只有
       * Persistent / U8Data / sdkdata 约 3.7GB —— 拿 67GB 去比剩余空间会误报「可能不够」。
       * 米哈游 Sophon 那条链路不传判据，copyBytes 为 null，仍按原来的 baseBytes 逻辑走。
       */
      const copyCost = result.copyBytes === null || result.copyBytes === undefined ? null : Number(result.copyBytes) || 0;
      const need = copyCost === null ? base : copyCost;
      sumFree.textContent = free ? `${formatSize(free)}（${result.drive || '目标盘'}）` : '读不到磁盘信息';
      sumReuse.textContent = base
        ? `约 ${formatSize(base)}${result.partial ? '（还在统计）' : ''}`
        : '没有可复用的基础客户端';
      if (!free) {
        sumSpace.textContent = '判断不了，先按默认目录继续也可以';
      } else if (!base) {
        sumSpace.textContent = '没有基础客户端，全部要下载';
        sumSpace.classList.add('is-warn');
      } else if (need > free) {
        // 硬链接只是省掉「内容相同」的那部分，不能承诺一定装得下
        const what = copyCost === null ? '基础客户端' : '实际要写入的部分';
        sumSpace.textContent = `可能不够：${what}比剩余空间大，相同文件会复用，仍建议先腾些空间`;
        sumSpace.classList.add('is-warn');
      } else {
        sumSpace.textContent = copyCost === null ? '够用' : `够用（实际只需写入约 ${formatSize(copyCost)}）`;
        sumSpace.classList.add('is-ok');
      }
      // 上一次可能因为缺基础客户端被拦住，条件补齐后要把按钮还回去
      if (errorBox) errorBox.textContent = '';
      // 能直接生成时把强制入口收起来，别让它长期挂在按钮栏里
      if (forceBtn) forceBtn.style.display = 'none';
      forceMode = false;
      restoreStart();
    } catch (error) {
      /*
       * estimate 遇到「没有基础客户端」「运行时目录不在同一个盘」这类硬性条件会直接抛错，
       * 那不是「读不到空间」，而是根本装不了 —— 原文透出，别糊成一句「直接开始也可以」。
       */
      sumReuse.textContent = '未知';
      sumFree.textContent = '未知';
      sumSpace.textContent = humanError(error);
      sumSpace.classList.add('is-warn');
      if (errorBox) errorBox.textContent = humanError(error);
      if (!running && !finishedOk) {
        start.disabled = true;
        start.textContent = '先按提示处理再开始';
      }
    }
  };
  refreshEstimate();

  const closeX = document.querySelector('.modal-head [data-close]');
  if (closeX) {
    closeX.addEventListener(
      'click',
      (event) => {
        if (running) {
          event.preventDefault();
          event.stopPropagation();
          minimizeTask();
        }
      },
      true
    );
  }
  const pickDir = document.querySelector('#sophon-pick-dir');
  if (pickDir) {
    pickDir.addEventListener('click', async () => {
      const dir = await api.pick.directory();
      if (!dir) return;
      selectedRuntimeRoot = dir;
      // 选的是「运行时根目录」，真正的客户端目录是 根目录\游戏\渠道，由主进程补全，
      // 所以这里先显示占位，等预估回来再写真实路径
      const label = document.querySelector('#sophon-target-dir');
      if (label) label.textContent = `${dir}（根目录，正在确定子目录…）`;
      // 换了目标盘，剩余空间就变了，预估得跟着重算
      refreshEstimate();
    });
  }
  /*
   * 强制入口：只在后端给了 canGenerate=false（跨批次）时出现。
   * 点它不会立刻开始，只是把主按钮放开并换成「强制生成（有风险）」——
   * 用户得再点一次主按钮，两步确认之后才真正带 force=true 发请求。
   */
  if (forceBtn) {
    forceBtn.addEventListener('click', () => {
      forceMode = true;
      forceBtn.style.display = 'none';
      if (running || finishedOk) return;
      start.disabled = false;
      start.innerHTML = `${icon('link')}强制生成（有风险）`;
    });
  }
  pause.addEventListener('click', async () => {
    paused = !paused;
    await api.servers.pauseSophon({ jobId, paused }).catch(() => {});
    pause.textContent = paused ? '继续' : '暂停';
    const phase = document.querySelector('#sophon-phase');
    if (phase) phase.textContent = paused ? '已暂停（点继续恢复）' : '恢复中…';
    if (paused) updateDock('已暂停', 0, '点任务条恢复窗口');
  });

  start.addEventListener('click', async () => {
    // 跑完之后这个按钮变成「完成」：只负责关窗并放行队列里的下一个任务
    if (finishedOk) {
      closeModal();
      return;
    }
    running = true;
    cancelled = false;
    job.status = 'running';
    __set_activeSophonJob(job);
    __set_sophonUi({
      restore: () => {
        if (backdrop) backdrop.style.display = '';
        document.body.classList.add('modal-open');
        document.body.classList.remove('sophon-minimized');
        renderTaskDock();
      },
      cancel: () => {
        cancelled = true;
        running = false;
        job.status = 'cancelled';
        api.servers.cancelSophon(jobId).catch(() => {});
        closeModal();
        hideDock();
        startNextSophonJob();
      },
    });
    renderTaskDock();
    // 任务在跑时这张弹窗的遮罩不挡页面，用户还能开别的游戏的面板
    if (backdrop) backdrop.classList.add('sophon-running-backdrop');
    start.disabled = true;
    start.textContent = '正在生成…';
    cancel.style.display = '';
    minimize.style.display = '';
    pause.style.display = '';
    progress.style.display = 'block';
    errorBox.textContent = '';
    paintStages(0);
    unsubscribe = api.onSophonProgress((event) => {
      if (event.jobId !== jobId) return;
      const total = Number(event.total) || 0;
      const processed = Number(event.processed) || 0;
      /*
       * 优先用主进程给的字节进度。
       * 渠道包（pack）阶段也带 processed/total，但那是「文件个数」，文件大小差
       * 一百倍，按个数算出来的百分比会长时间停在原地；主进程已经按字节算好了
       * percent，直接用，只有老事件没带这个字段时才退回按个数算。
       */
      const explicitPercent = Number(event.percent);
      /*
       * percent 有个约定：-1 表示「总量还不知道」（progress-meter 在 totalBytes<=0 时就这么发）。
       * 只判 Number.isFinite 会把 -1 当成合法值，clamp 成 0，进度条被硬按回起点，
       * 下面按 processed/total 算的回落分支也永远走不到 —— 必须单独排除负数。
       */
      const percent =
        Number.isFinite(explicitPercent) && explicitPercent >= 0
          ? Math.max(0, Math.min(100, explicitPercent))
          : total
            ? Math.min(100, (processed / total) * 100)
            : 0;
      const stage = SOPHON_PHASE_STAGE[event.phase] ?? 2;
      const phases = {
        start: '读取官方清单',
        clean: '清理上次残留的运行时目录',
        scan: '扫描基础客户端文件',
        version: `目标版本 ${event.tag || ''}`,
        manifest: '读取清单与分块索引',
        install: '写入文件',
        download: '下载分块',
        patch: '应用补丁',
        // ldiff 预修补阶段：先把能就地补的文件补掉，再进 chunk 校验，界面上要能看出这一步在干什么
        ldiff: '本地补丁修补（省流）',
        link: '硬链接复用文件',
        // 硬链接完再把渠道差异文件盖上去（终末地 / 明日方舟的运行时生成）
        overlay: '覆盖渠道差异文件',
        pack: '下载渠道差异包',
        done: '完成',
      };
      // 目标版本一读出来就填进结论卡，别让用户猜这次要装哪个版本
      if (event.tag && sumTag) sumTag.textContent = event.tag;
      if (event.phase === 'ldiff') {
        ldiffSeen = true;
        if (ldiffLine) {
          ldiffLine.hidden = false;
          ldiffLine.textContent = sophonProgressStats(event);
        }
      }
      // 文件都写完了但还没收到 done，说明在收尾校验，阶段条前进一格
      const activeStage = percent >= 100 && stage === 2 ? 3 : stage;
      // 主进度条只表示「当前这一步走到哪」，切换步骤时自然从 0 起，不和上一步的 100% 混在一起
      // 弹窗关闭或被替换后只更新后台任务，不碰新窗口的同名控件。
      if (progress?.isConnected) {
        paintStages(activeStage, { percent: event.phase === 'done' ? 100 : percent });
        document.querySelector('#sophon-phase').textContent = `第 ${activeStage + 1}/${
          SOPHON_STAGES.length
        } 步 · ${phases[event.phase] || '处理中…'}`;
        document.querySelector('#sophon-count').textContent = total ? `${processed} / ${total}` : '';
        const barWrap = document.querySelector('#sophon-bar-wrap');
        const stepPercent = event.phase === 'done' ? 100 : percent;
        // 没有计数的一步（比如 just 拿到版本号）用滚动条表示「在跑」，别让它干停在 0%
        barWrap?.classList.toggle('indeterminate', !total && event.phase !== 'done');
        document.querySelector('#sophon-bar').style.width = `${stepPercent}%`;
        const stats = sophonProgressStats(event);
        document.querySelector('#sophon-stats').textContent = stats;
        document.querySelector('#sophon-current').textContent = event.current || '';
        // 三行子任务：下载 / 安装 / 校验各自的完成量与速度
        progressRowState = paintProgressRows('sophon-rows', event, progressRowState);
      }
      updateDock(
        phases[event.phase] || '处理中…',
        event.phase === 'done' ? 100 : percent,
        sophonProgressStats(event, true),
        event.current || '',
        stage
      );
    });

    try {
      const result = await (isUpdate
        ? api.servers.updateSophon({ gameId, serverId, jobId })
        : api.servers.prepareSophon({
            gameId,
            serverId,
            jobId,
            runtimeRoot: selectedRuntimeRoot || undefined,
            force: forceMode || undefined,
          }));
      if (result.cancelled || cancelled) {
        // 停了就是停了：坞里不留残影，免得左下角一直挂着一条什么都没有的条目
        job.status = 'cancelled';
        __set_sophonJobs(sophonJobs.filter((item) => item !== job));
        hideDock();
        toast('已停止生成，可以下次继续', 'info');
        return;
      }
      running = false;
      job.status = 'done';
      job.percent = 100;
      // 任务结束就从坞里摘掉：坞只负责「还在跑的」，结果这一屏本来就在前台开着，
      // 再挂一条「已完成」只会一直赖在那个角落
      __set_sophonJobs(sophonJobs.filter((item) => item !== job));
      hideDock();
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
      /*
       * 完成后不自动关窗：这一屏里有「省了多少、哪些文件没走补丁」，
       * 只发一条几秒就消失的 toast 等于让用户自己猜。改成留在弹窗里，
       * 用户点「完成」再关，关的时候才放行队列里的下一个任务。
       */
      finishedOk = true;
      paintStages(SOPHON_STAGES.length - 1);
      // 结果卡出来时把进度区也收口：别停在「处理中… 90/126」让人以为还差一点没跑完
      const finishPhase = document.querySelector('#sophon-phase');
      if (finishPhase) finishPhase.textContent = `第 ${SOPHON_STAGES.length}/${SOPHON_STAGES.length} 步 · 完成`;
      const finishCount = document.querySelector('#sophon-count');
      if (finishCount) finishCount.textContent = '';
      const finishBarWrap = document.querySelector('#sophon-bar-wrap');
      finishBarWrap?.classList.remove('indeterminate');
      const finishBar = document.querySelector('#sophon-bar');
      if (finishBar) finishBar.style.width = '100%';
      showResult(result);
      const ldiffNote =
        result.ldiff && result.ldiff.applied > 0
          ? `，其中 ${result.ldiff.applied} 个由本地补丁修好、省流 ${formatSize(result.ldiff.saveBytes || 0)}`
          : '';
      toast(
        `${isUpdate ? '更新' : '生成'}完成（${result.tag}）：硬链接 ${result.linked} 个 · 下载 ${result.downloaded} 个${ldiffNote}`,
        'success'
      );
    } catch (error) {
      job.status = cancelled ? 'cancelled' : 'error';
      /*
       * 失败时把进度区收口成「已中止」。
       * 以前只往下面塞一行红字，进度条还挂在「第 1/5 步 · 读取官方清单」的滚动动画上，
       * 用户以为它在读清单，其实任务已经退出了 —— 这个假卡死比错误本身更误导人。
       */
      const failWrap = document.querySelector('#sophon-bar-wrap');
      failWrap?.classList.remove('indeterminate');
      const failPhase = document.querySelector('#sophon-phase');
      if (failPhase) failPhase.textContent = cancelled ? '已停止' : '已中止 · 原因见下方';
      const failCurrent = document.querySelector('#sophon-current');
      if (failCurrent) failCurrent.textContent = '';
      // 失败 / 停止同样不在坞里留残影：错误就写在这一屏上，坞只放还在跑的任务
      __set_sophonJobs(sophonJobs.filter((item) => item !== job));
      hideDock();
      if (cancelled) toast('已停止生成', 'info');
      else {
        errorBox.textContent = humanError(error);
        toast(humanError(error), 'error');
      }
      startNextSophonJob();
    } finally {
      running = false;
      hideDock();
      start.disabled = false;
      start.textContent = finishedOk ? '完成' : '重新尝试';
      cancel.style.display = 'none';
      minimize.style.display = 'none';
      pause.style.display = 'none';
      pause.textContent = '暂停';
      paused = false;
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
    }
  });

  cancel.addEventListener('click', () => {
    cancelled = true;
    cancel.disabled = true;
    api.servers.cancelSophon(jobId).catch(() => {});
  });

  if (options.autoStart) {
    setTimeout(() => start.click(), 180);
  }
}

/** 两个服务器是否共用同一个安装目录（官服/B服 常见）。 */
export function sameRoot(a, b) {
  if (!a || !b) return false;
  const left = String(a.root || '').replace(/[\\/]+$/, '').toLowerCase();
  const right = String(b.root || '').replace(/[\\/]+$/, '').toLowerCase();
  return Boolean(left) && left === right;
}

export function openLinkModal(gameId) {
  const game = state.games.find((item) => item.id === gameId);
  if (!game) return;
  const servers = game.servers || [];
  const usable = servers.filter((server) => server.exists);
  /*
   * 这里不再拿「至少两个已配置的服务器」当门槛。
   * 玩家没有官服客户端、但本机有完整游戏目录时，靠自定义文件夹照样能合并；
   * 以前那种「还需要两个客户端」的空状态会把人直接挡在门外。
   */
  const option = (server) =>
    `<option value="${esc(server.id)}">${esc(server.name)}${
      server.exists ? '' : ' · 未配置启动程序'
    }</option>`;
  const defaultSource = usable.find((server) => server.active) || usable[0] || servers[0] || null;
  /*
   * 官服和 B 服常常装在同一目录（只是启动程序不同），这种组合压根没法建硬链接。
   * 默认目标优先挑一个目录不同的，免得用户一打开就撞上「源目录和目标目录相同」。
   */
  const defaultTarget =
    servers.find(
      (server) =>
        server.id !== (defaultSource && defaultSource.id) &&
        server.exists &&
        !sameRoot(server, defaultSource)
    ) ||
    servers.find((server) => server.id !== (defaultSource && defaultSource.id)) ||
    null;

  const html = `
    <div class="modal-backdrop" data-backdrop>
      <div class="modal sw-link-modal" role="dialog" aria-modal="true">
        <div class="modal-head">
          <div>
            <h2>硬链接去重</h2>
            <p>${esc(game.name)} · 把两个客户端里完全相同的文件合成同一份，不多删、不改内容。</p>
          </div>
          <button class="modal-close" data-close title="关闭">${icon('x')}</button>
        </div>
        <div class="modal-body">
          ${
            servers.length
              ? `<ol class="sw-steps" id="sw-link-steps">
                  <li class="sw-step is-active"><span>1</span><strong>选对象</strong></li>
                  <li class="sw-step"><span>2</span><strong>预检</strong></li>
                  <li class="sw-step"><span>3</span><strong>执行</strong></li>
                </ol>
                <p class="sw-note">${icon(
                  'alert',
                  'xs'
                )}<span>开工前关掉游戏和官方启动器。只合并两边<b>大小和内容都相同</b>的文件；内容不同、目标端独有、游戏存档都不会被改动。</span></p>
                <details class="sw-note-more">
                  <summary>注意</summary>
                  <p>终末地的 <code>U8Data</code> 与 <code>sdkdata</code> 存的是渠道登录态，会自动跳过——合并了会让一边登录改写另一边的配置。快速比较只影响预检速度，真正合并时一律逐文件完整校验。</p>
                </details>
                <section class="sw-link-step" id="link-step-1">
                  <div class="link-pair">
                    <div class="field" style="margin-bottom:0">
                      <label>源客户端（文件从这里复用）</label>
                      <select class="select" id="link-source" style="width:100%">${servers
                        .map(option)
                        .join('')}</select>
                    </div>
                    <button type="button" class="link-swap" id="link-swap" title="交换源和目标" aria-label="交换源和目标">${icon(
                      'shuffle'
                    )}</button>
                    <div class="field" style="margin-bottom:0">
                      <label>目标客户端（被合并的一方）</label>
                      <select class="select" id="link-target" style="width:100%">${servers
                        .map(option)
                        .join('')}</select>
                    </div>
                  </div>
                  <p class="sw-link-dirs" id="link-dirs" hidden></p>
                  <p class="sw-link-same" id="link-same" hidden></p>
                  <div class="sw-link-custom">
                    <div class="sw-link-custom-head">自定义文件夹（可选）· 没有对应渠道的 exe 也能用</div>
                    <div class="field-row">
                      <div class="field" style="margin-bottom:0">
                        <label>源目录</label>
                        <div class="input-group">
                          <input id="link-source-root" placeholder="留空则用源客户端的安装目录" spellcheck="false" />
                          <button type="button" class="btn btn-ghost" id="pick-link-source-root">${icon(
                            'folder'
                          )}浏览</button>
                        </div>
                      </div>
                      <div class="field" style="margin-bottom:0">
                        <label>目标目录</label>
                        <div class="input-group">
                          <input id="link-target-root" placeholder="留空则用目标客户端的安装目录" spellcheck="false" />
                          <button type="button" class="btn btn-ghost" id="pick-link-target-root">${icon(
                            'folder'
                          )}浏览</button>
                        </div>
                      </div>
                    </div>
                    <p class="hint">两个目录要么都填、要么都留空。填了就只比较这两个文件夹，不再要求服务器配好 exe。</p>
                  </div>
                  <div class="field">
                    <label>比对方式</label>
                    <div class="mode-options">
                      <label class="mode-card">
                        <input type="radio" name="link-mode" value="full" checked />
                        <span><strong>完整校验</strong><small>逐文件比对 SHA-256，最可靠；大客户端会慢一些。</small></span>
                      </label>
                      <label class="mode-card">
                        <input type="radio" name="link-mode" value="fast" />
                        <span><strong>快速比较</strong><small>大小 + 每 4MB 抽 1MB（8MB 以下、256MB 以上直接全量），</small><small>只用于预检估算；真正建立硬链接时仍逐文件完整校验。</small></span>
                      </label>
                    </div>
                  </div>
                </section>
                <section class="sw-link-step" id="link-step-2" hidden>
                  <div class="link-preview" id="link-preview" style="display:none"></div>
                </section>
                <section class="sw-link-step" id="link-step-3" hidden>
                  <div class="sw-result" id="link-result" hidden></div>
                </section>
                <div class="link-progress" id="link-progress" style="display:none">
                  <div class="link-progress-head">
                    <strong id="link-phase">准备中…</strong>
                    <span id="link-count"></span>
                  </div>
                  <div class="progress-bar"><span id="link-bar" style="width:0%"></span></div>
                  <div class="link-progress-meta">
                    <span id="link-saved"></span>
                    <span id="link-current"></span>
                  </div>
                  <div class="progress-rows" id="link-rows" hidden>
                    <div class="progress-row" data-row="download" hidden>
                      <span class="pr-icon">↓</span><span class="pr-label">比对</span>
                      <span class="pr-value"></span><span class="pr-speed"></span>
                    </div>
                    <div class="progress-row" data-row="install" hidden>
                      <span class="pr-icon">📦</span><span class="pr-label">链接</span>
                      <span class="pr-value"></span><span class="pr-speed"></span>
                    </div>
                  </div>
                </div>
                <div class="field-error" id="link-error"></div>`
              : `<div class="empty" style="padding:38px 20px">
                  <div class="empty-icon">${icon('link')}</div>
                  <h3>这个游戏还没有服务器</h3>
                  <p>先去服务器管理里添加一个客户端；如果你只是想让两个目录合并，也可以先添加任意一个再回来用自定义文件夹。</p>
                  <button class="btn btn-ghost" data-close>知道了</button>
                </div>`
          }
        </div>
        <div class="modal-foot">
          <button class="btn btn-ghost" id="link-back" style="display:none">上一步</button>
          <button class="btn btn-ghost" data-close>关闭</button>
          ${
            servers.length
              ? `<button class="btn btn-ghost" id="link-cancel" style="display:none">停止</button>
                 <button class="btn btn-primary" id="link-start">${icon('search')}下一步：预检</button>`
              : ''
          }
        </div>
      </div>
    </div>`;

  let step = 1;
  let running = false;
  // 预检和真正的合共用同一个进度区，靠这个标记区分事件归属
  let previewing = false;
  // 两步流程：先检测出可合并的文件，用户确认后才真的建链接
  let previewResult = null;
  let currentJobId = null;
  let merged = false;
  let unsubProgress = null;
  let unsubPreview = null;

  openModal(html, {
    onClose: () => {
      if (unsubProgress) unsubProgress();
      if (unsubPreview) unsubPreview();
      if (running && currentJobId) api.servers.cancelLink(currentJobId).catch(() => {});
    },
  });

  if (!servers.length) return;

  const sourceSelect = document.querySelector('#link-source');
  const targetSelect = document.querySelector('#link-target');
  const startButton = document.querySelector('#link-start');
  const cancelButton = document.querySelector('#link-cancel');
  const progress = document.querySelector('#link-progress');
  const phase = document.querySelector('#link-phase');
  const count = document.querySelector('#link-count');
  const bar = document.querySelector('#link-bar');
  const saved = document.querySelector('#link-saved');
  const current = document.querySelector('#link-current');
  const error = document.querySelector('#link-error');
  const previewBox = document.querySelector('#link-preview');
  const resultBox = document.querySelector('#link-result');
  const sameNote = document.querySelector('#link-same');
  const dirsNote = document.querySelector('#link-dirs');
  const backButton = document.querySelector('#link-back');
  const stepNodes = [1, 2, 3].map((index) => document.querySelector(`#link-step-${index}`));
  const stepDots = [...document.querySelectorAll('#sw-link-steps .sw-step')];
  const linkSourceRoot = document.querySelector('#link-source-root');
  const linkTargetRoot = document.querySelector('#link-target-root');

  if (defaultSource) sourceSelect.value = defaultSource.id;
  if (defaultTarget) targetSelect.value = defaultTarget.id;

  const modeOf = () => document.querySelector('input[name="link-mode"]:checked').value;

  /* 路径比较统一走「正斜杠转反斜杠 + 去尾斜杠 + 小写」，否则 G:/X 和 G:\X\ 会被当成两个目录 */
  const normalizeDir = (dir) =>
    String(dir || '')
      .replace(/\//g, '\\')
      .replace(/\\+$/, '')
      .trim()
      .toLowerCase();
  const driveOf = (dir) => {
    const matched = String(dir || '')
      .replace(/\//g, '\\')
      .match(/^([a-zA-Z]):/);
    return matched ? matched[1].toUpperCase() : '';
  };

  /*
   * 第一步就在本地判一次能不能合并。
   *
   * 以前是点到最后一步才由后端抛「源目录和目标目录相同」，用户要重来一遍；
   * 官服和 B 服装在同一文件夹又是最常见的情况，所以这里当场说清楚并禁用下一步。
   */
  function checkDirs() {
    const customSource = linkSourceRoot.value.trim();
    const customTarget = linkTargetRoot.value.trim();
    const source = servers.find((item) => item.id === sourceSelect.value) || null;
    const target = servers.find((item) => item.id === targetSelect.value) || null;

    if (customSource || customTarget) {
      if (!customSource || !customTarget) {
        return { problem: '自定义文件夹需要同时指定源目录和目标目录。' };
      }
      if (normalizeDir(customSource) === normalizeDir(customTarget)) {
        return { problem: '源目录和目标目录填的是同一个文件夹，没有可合并的内容。' };
      }
      if (driveOf(customSource) && driveOf(customTarget) && driveOf(customSource) !== driveOf(customTarget)) {
        return { problem: '两个目录不在同一个磁盘分区，Windows 无法创建硬链接。' };
      }
      return { ok: true, custom: true, sourceRoot: customSource, targetRoot: customTarget, source, target };
    }

    if (!source || !target) return { problem: '请选择源客户端和目标客户端。' };
    if (source.id === target.id) {
      // 只有一行服务器的游戏（自建游戏常见）拿自己和自己比没有意义，直接把人引到自定义文件夹
      return {
        problem:
          servers.length < 2
            ? '这个游戏只有一行服务器，没法拿它和自己比。请在下面「自定义文件夹」里分别填源目录和目标目录。'
            : '源客户端和目标客户端不能是同一个。',
      };
    }
    const missing = [source, target].find((item) => !item.exists);
    if (missing) {
      return {
        problem: `${missing.name} 还没有配置启动程序（.exe）。可以先去服务器管理里选好，或者直接在下面的「自定义文件夹」里填两个完整目录。`,
      };
    }
    if (!source.root || !target.root) {
      return { problem: '读不到安装目录，请在「自定义文件夹」里手动填两个目录。' };
    }
    if (normalizeDir(source.root) === normalizeDir(target.root)) {
      return {
        problem:
          '这两个客户端装在同一个文件夹里（官服和 B 服常常是这样），没有可合并的内容。换一个目录不同的客户端，或者在下面「自定义文件夹」里分别填两个目录。',
      };
    }
    if (driveOf(source.root) !== driveOf(target.root)) {
      return { problem: '两个目录不在同一个磁盘分区，Windows 无法创建硬链接。' };
    }
    return { ok: true, custom: false, sourceRoot: source.root, targetRoot: target.root, source, target };
  }

  /* 第一步的实时反馈：能合并就把两个真实目录摊开给用户看，不能就说明原因并禁用下一步 */
  function paintStep1() {
    if (!startButton) return;
    const check = checkDirs();
    if (dirsNote) {
      dirsNote.hidden = !check.ok;
      dirsNote.textContent = check.ok ? `将比较：${check.sourceRoot} → ${check.targetRoot}` : '';
    }
    if (sameNote) {
      sameNote.hidden = Boolean(check.ok);
      sameNote.textContent = check.ok ? '' : check.problem;
    }
    if (step === 1) {
      startButton.disabled = !check.ok;
      startButton.textContent = '下一步：预检';
    }
    return check;
  }

  function paintStep() {
    stepNodes.forEach((node, index) => {
      if (node) node.hidden = index + 1 !== step;
    });
    stepDots.forEach((node, index) => {
      node.classList.toggle('is-active', index + 1 === step);
      node.classList.toggle('is-done', index + 1 < step);
      node.querySelector('span').textContent = index + 1 < step ? '✓' : String(index + 1);
    });
    if (backButton) backButton.style.display = step > 1 && !running && !merged ? '' : 'none';
    if (step === 1) {
      paintStep1();
    } else if (step === 2) {
      startButton.disabled = running || !previewResult || !previewResult.matchable;
      startButton.textContent =
        previewResult && previewResult.matchable
          ? `开始合并（省 ${fmtBytes(previewResult.matchableBytes || 0)}）`
          : '重新预检';
    } else {
      startButton.disabled = running;
      startButton.textContent = merged ? '完成' : '正在合并…';
    }
  }

  /* 交换源 / 目标：常用操作，别让用户把两个下拉各点一遍 */
  document.querySelector('#link-swap').addEventListener('click', () => {
    if (running) return;
    const sourceId = sourceSelect.value;
    sourceSelect.value = targetSelect.value;
    targetSelect.value = sourceId;
    const sourceDir = linkSourceRoot.value;
    linkSourceRoot.value = linkTargetRoot.value;
    linkTargetRoot.value = sourceDir;
    resetPreview();
    paintStep1();
  });

  /*
   * 硬链接弹窗自己的三行子任务（比对 / 链接）。
   *
   * 这条链路的阶段只有 scan / compare / link / done，和更新弹窗那套
   * （download / install / verify）不是一回事，所以单独算：
   * - 比对阶段报「已比过的字节 / 候选总字节」
   * - 链接阶段报「已链接的字节 / 候选总字节」，另一半是省下的空间
   * 两个数都来自 electron/link.js 的 bytesDone / totalBytes，没有就整行藏起来。
   */
  function paintLinkRows(p) {
    const root = document.querySelector('#link-rows');
    if (!root) return;
    const phase = String(p?.phase || '');
    const totalBytes = Number(p?.totalBytes) || 0;
    const bytesDone = Number(p?.bytesDone) || 0;
    const speedText = formatSpeedText(p?.bytesPerSec);
    const rows = root.querySelectorAll('.progress-row');
    let any = false;
    for (const row of rows) {
      const key = row.dataset.row;
      const isCompareRow = key === 'download';
      const active =
        (isCompareRow && (phase === 'compare' || phase === 'scan')) || (!isCompareRow && phase === 'link');
      const value =
        totalBytes > 0 && (phase === 'compare' || phase === 'scan' || phase === 'link')
          ? `${fmtBytes(bytesDone)} / ${fmtBytes(totalBytes)}`
          : '';
      row.hidden = !value;
      if (!value) continue;
      any = true;
      row.classList.toggle('is-active', active);
      row.classList.toggle('is-idle', !active);
      const valueEl = row.querySelector('.pr-value');
      if (valueEl) valueEl.textContent = value;
      const speedEl = row.querySelector('.pr-speed');
      if (speedEl) {
        const etaText = formatEta(p?.etaSeconds);
        speedEl.textContent = active && speedText ? `${speedText}${etaText ? ` · 剩 ${etaText}` : ''}` : '';
      }
    }
    root.hidden = !any;
  }

  function setProgress(p) {
    progress.style.display = 'block';
    const percent = p.total > 0 ? Math.min(100, (p.processed / p.total) * 100) : 0;
    bar.style.width = `${p.phase === 'done' ? 100 : percent}%`;
    count.textContent = p.total > 0 ? `${p.processed} / ${p.total} 个候选` : '';
    saved.textContent = `已合并 ${p.linked || 0} 个 · 节省 ${fmtBytes(p.savedBytes || 0)}`;
    current.textContent = p.current || '';
    if (p.phase === 'scan') phase.textContent = '正在扫描两个目录…';
    else if (p.phase === 'compare') phase.textContent = '正在比对文件内容…';
    else if (p.phase === 'link') phase.textContent = '正在建立硬链接…';
    else if (p.phase === 'done') phase.textContent = p.cancelled ? '已停止' : '正在收尾…';
    paintLinkRows(p);
  }

  unsubProgress = api.onLinkProgress((payload) => {
    // 预检和合并共用同一个进度区，previewing 期间不能让合并事件串进来
    if (!payload || payload.gameId !== gameId || previewing) return;
    if (running) {
      currentJobId = payload.jobId || currentJobId;
      cancelButton.style.display = '';
    }
    setProgress(payload);
  });

  /* 每个游戏各自记住上次选的自定义目录，下次打开自动填回 */
  const linkRootsKey = `vela:link-roots:${gameId}`;
  try {
    const savedRoots = JSON.parse(localStorage.getItem(linkRootsKey) || 'null');
    if (savedRoots && typeof savedRoots === 'object') {
      if (savedRoots.source) linkSourceRoot.value = savedRoots.source;
      if (savedRoots.target) linkTargetRoot.value = savedRoots.target;
    }
  } catch {
    /* optional recollection */
  }

  function rememberLinkRoots() {
    try {
      localStorage.setItem(
        linkRootsKey,
        JSON.stringify({
          source: linkSourceRoot.value.trim(),
          target: linkTargetRoot.value.trim(),
        })
      );
    } catch {
      /* optional recollection */
    }
  }

  document.querySelector('#pick-link-source-root').addEventListener('click', async () => {
    const picked = await api.pick.directory();
    if (picked) {
      linkSourceRoot.value = picked;
      resetPreview();
      paintStep1();
    }
  });
  document.querySelector('#pick-link-target-root').addEventListener('click', async () => {
    const picked = await api.pick.directory();
    if (picked) {
      linkTargetRoot.value = picked;
      resetPreview();
      paintStep1();
    }
  });

  /* 预检结果：先说人话（能合并多少、省多少、哪些不动），再看数字 */
  function renderPreview(result, mode) {
    // 几百 MB 摊在 100 多 GB 上四舍五入就成了 0%，显示「<1%」比「0%」诚实
    const raw = result.targetBytes ? (result.matchableBytes / result.targetBytes) * 100 : 0;
    const percent = raw > 0 && raw < 1 ? '<1' : Math.round(raw);
    previewBox.innerHTML = `
      <div class="link-preview-head">
        <strong>预检完成</strong>
        <span>${mode === 'fast' ? '快速比较（仅估算）' : '完整校验'}</span>
      </div>
      <p class="sw-preview-line">
        完全相同的文件 <b>${result.matchable || 0}</b> 个可以合并，省下约 <b>${fmtBytes(
          result.matchableBytes || 0
        )}</b>；内容不同的 <b>${result.different || 0}</b> 个、只在目标端存在的 <b>${
          result.targetOnly || 0
        }</b> 个会原样保留。
      </p>
      <div class="link-preview-grid">
        <div class="link-stat is-accent">
          <span class="link-stat-num">${fmtBytes(result.matchableBytes || 0)}</span>
          <span class="link-stat-label">可以合并 · ${result.matchable || 0} 个文件</span>
        </div>
        <div class="link-stat">
          <span class="link-stat-num">${fmtBytes(result.alreadyLinkedBytes || 0)}</span>
          <span class="link-stat-label">已经合并过 · ${result.alreadyLinked || 0} 个</span>
        </div>
        <div class="link-stat">
          <span class="link-stat-num">${fmtBytes(result.differentBytes || 0)}</span>
          <span class="link-stat-label">内容不同（不动）· ${result.different || 0} 个</span>
        </div>
        <div class="link-stat">
          <span class="link-stat-num">${fmtBytes(result.targetOnlyBytes || 0)}</span>
          <span class="link-stat-label">目标端独有（保留）· ${result.targetOnly || 0} 个</span>
        </div>
      </div>
      <p class="link-preview-note">目标目录共 ${fmtBytes(result.targetBytes || 0)}，合并后大约省下 ${percent}%。</p>
    `;
    previewBox.style.display = 'block';
  }

  /* 换了源/目标/比对方式，之前的预检结果就作废，得重新检一遍 */
  function resetPreview() {
    previewResult = null;
    previewBox.style.display = 'none';
    previewBox.innerHTML = '';
    if (resultBox) resultBox.hidden = true;
  }

  [sourceSelect, targetSelect].forEach((select) =>
    select.addEventListener('change', () => {
      if (running) return;
      resetPreview();
      paintStep1();
    })
  );
  document.querySelectorAll('input[name="link-mode"]').forEach((input) =>
    input.addEventListener('change', () => {
      if (running) return;
      resetPreview();
      paintStep1();
    })
  );
  [linkSourceRoot, linkTargetRoot].forEach((input) =>
    input.addEventListener('input', () => {
      if (running) return;
      resetPreview();
      paintStep1();
    })
  );

  unsubPreview = api.onLinkPreviewProgress((payload) => {
    if (!payload || payload.gameId !== gameId || !previewing) return;
    currentJobId = payload.jobId || currentJobId;
    progress.style.display = 'block';
    const percent = payload.total > 0 ? Math.min(100, (payload.processed / payload.total) * 100) : 0;
    bar.style.width = `${percent}%`;
    phase.textContent = payload.phase === 'scan' ? '正在扫描两个目录…' : '正在比对文件内容…';
    count.textContent = payload.total > 0 ? `${payload.processed} / ${payload.total} 个候选` : '';
    saved.textContent = `已找到 ${payload.matchable || 0} 个可合并 · ${fmtBytes(payload.matchableBytes || 0)}`;
    current.textContent = payload.current || '';
  });

  /*
   * 后端约定：sourceRoot / targetRoot 要么同时给、要么同时不给。
   * 只给一个会被直接抛「自定义文件夹需要同时指定源目录和目标目录」，
   * 所以这里按 check.custom 统一决定传还是传空串。
   */
  function buildPayload(check) {
    return {
      gameId,
      sourceId: sourceSelect.value,
      targetId: targetSelect.value,
      mode: modeOf(),
      sourceRoot: check.custom ? check.sourceRoot : '',
      targetRoot: check.custom ? check.targetRoot : '',
    };
  }

  /* 第 2 步：只读检测，不改任何文件 */
  async function runPreview(check) {
    running = true;
    previewing = true;
    error.textContent = '';
    progress.style.display = 'block';
    bar.style.width = '0%';
    count.textContent = '';
    saved.textContent = '';
    current.textContent = '';
    phase.textContent = '正在准备…';
    cancelButton.style.display = '';
    cancelButton.disabled = false;
    startButton.disabled = true;
    startButton.textContent = '正在预检…';
    try {
      const result = await api.servers.linkPreview(buildPayload(check));
      currentJobId = result.jobId || currentJobId;
      if (result.cancelled) {
        phase.textContent = '已停止预检';
        startButton.disabled = false;
        startButton.textContent = '重新预检';
        return;
      }
      previewResult = result;
      renderPreview(result, modeOf());
      progress.style.display = 'none';
      if (!result.matchable) {
        startButton.disabled = true;
        startButton.textContent = '没有可合并的文件';
        error.textContent =
          '这两个目录里没有内容完全相同的文件：要么之前已经合并过，要么两边的文件都不一样。换一组目录再试。';
        return;
      }
      startButton.disabled = false;
      startButton.textContent = `开始合并（省 ${fmtBytes(result.matchableBytes || 0)}）`;
      toast(`预检完成：可合并 ${result.matchable} 个文件`, 'info');
    } catch (err) {
      // 后端的中文错误原样透出（同盘校验、启动程序不存在、目录相同……），不自己改写成模糊说法
      error.textContent = humanError(err);
      phase.textContent = '预检没完成';
      startButton.disabled = false;
      startButton.textContent = '重新预检';
    } finally {
      running = false;
      previewing = false;
      currentJobId = null;
      cancelButton.style.display = 'none';
    }
  }

  function showLinkResult(result, cancelled) {
    if (!resultBox) return;
    resultBox.hidden = false;
    resultBox.innerHTML = `
      <strong class="sw-result-title">${cancelled ? '已停止合并' : '合并完成'}</strong>
      <div class="sw-result-grid">
        <div class="sw-result-item"><span>合并文件</span><strong>${result.linked || 0} 个</strong></div>
        <div class="sw-result-item"><span>节省空间</span><strong>${fmtBytes(result.savedBytes || 0)}</strong></div>
        <div class="sw-result-item"><span>跳过</span><strong>${result.skipped || 0} 个</strong></div>
      </div>
      <p class="sw-result-note">检查了 ${result.total || 0} 个候选${
        result.errors && result.errors.length
          ? `；${result.errors.length} 个文件被占用或读取失败，已跳过`
          : ''
      }。${cancelled ? '已经合并的文件保持合并状态，不会回退。' : '两边的游戏存档和不同文件都没有改动。'}</p>`;
  }

  /* 第 3 步：真的建立硬链接 */
  async function runLink() {
    const check = checkDirs();
    if (!check.ok) {
      error.textContent = check.problem;
      return;
    }
    running = true;
    merged = false;
    error.textContent = '';
    progress.style.display = 'block';
    bar.style.width = '0%';
    count.textContent = '';
    saved.textContent = '';
    current.textContent = '';
    phase.textContent = '正在准备…';
    cancelButton.style.display = '';
    cancelButton.disabled = false;
    startButton.disabled = true;
    startButton.textContent = '正在合并…';
    try {
      const result = await api.servers.link(buildPayload(check));
      merged = true;
      showLinkResult(result, Boolean(result.cancelled));
      startButton.disabled = false;
      startButton.textContent = '完成';
      if (result.cancelled) {
        toast('已停止合并，已经合并的文件保持不变', 'info');
      } else {
        toast(`合并完成：${result.linked || 0} 个文件，省下 ${fmtBytes(result.savedBytes || 0)}`, 'success');
      }
    } catch (err) {
      error.textContent = humanError(err);
      phase.textContent = '合并没能完成';
      startButton.disabled = false;
      startButton.textContent = '重试合并';
    } finally {
      running = false;
      currentJobId = null;
      cancelButton.style.display = 'none';
      // 失败时保留「上一步」，让用户回去改目录或换客户端，而不是只剩一个重试按钮
      if (merged && backButton) backButton.style.display = 'none';
    }
  }

  startButton.addEventListener('click', async () => {
    if (step === 1) {
      const check = checkDirs();
      if (!check.ok) {
        error.textContent = check.problem;
        paintStep1();
        return;
      }
      error.textContent = '';
      rememberLinkRoots();
      previewResult = null;
      resetPreview();
      step = 2;
      paintStep();
      await runPreview(check);
      return;
    }
    if (step === 2) {
      if (running) return;
      const check = checkDirs();
      if (!check.ok) {
        error.textContent = check.problem;
        step = 1;
        paintStep();
        return;
      }
      if (!previewResult || !previewResult.matchable) {
        await runPreview(check);
        return;
      }
      step = 3;
      paintStep();
      await runLink();
      return;
    }
    if (step === 3) {
      if (running) return;
      // 失败后停在第三步，按钮是「重试合并」，别把它当成「完成」直接关窗
      if (!merged) {
        await runLink();
        return;
      }
      closeModal();
    }
  });

  if (backButton) {
    backButton.addEventListener('click', () => {
      if (running || merged) return;
      step = 1;
      error.textContent = '';
      progress.style.display = 'none';
      resetPreview();
      paintStep();
    });
  }

  cancelButton.addEventListener('click', async () => {
    if (!currentJobId) return;
    cancelButton.disabled = true;
    phase.textContent = '正在停止…';
    await api.servers.cancelLink(currentJobId).catch(() => {});
    cancelButton.disabled = false;
  });

  paintStep();
}

/*
 * WeGame 版鸣潮转换（2026-11-11 用户拍板，按钮位置：服务器管理下面）。
 *
 * 原理（B站评论区实测 + 官B服 99.24% 相似佐证）：WeGame 版与官方启动器版的
 * Client/ 主体是同一份文件。把官方版目录整树硬链接进 WeGame 的
 * `WeGameApps\downloading\2002137\`，WeGame 能识别已就位的文件，
 * 用户再在 WeGame 里点「继续下载」补 <1GB 渠道件即可启动。
 * 全程只写 WeGame 自己的目录，官方版本体一个字节不动。
 */
export function openWeGameConvertModal(gameId) {
  const game = state.games.find((item) => item.id === gameId);
  if (!game || game.builtinKey !== 'wutheringwaves') return;
  const html = `
    <div class="modal-backdrop" data-backdrop>
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-head">
          <div>
            <h2>转换为 WeGame 版</h2>
            <p>${esc(game.name)} · 把已装好的官方版硬链接进 WeGame，之后在 WeGame 里补齐渠道件即可启动</p>
          </div>
          <button class="modal-close" data-close title="关闭">${icon('x')}</button>
        </div>
        <div class="modal-body">
          <div id="wegame-probe" class="wegame-probe">
            <p class="sw-note">${icon('alert', 'xs')}<span>正在检查官方版客户端与 WeGame 目录…</span></p>
          </div>
          <div class="link-progress" id="wegame-progress" style="display:none">
            <div class="link-progress-head">
              <strong id="wegame-phase">准备中…</strong>
              <span id="wegame-count"></span>
            </div>
            <div class="progress-bar"><span id="wegame-bar" style="width:0%"></span></div>
            <div class="link-progress-meta">
              <span id="wegame-linked"></span>
              <span id="wegame-current"></span>
            </div>
          </div>
          <div class="field-error" id="wegame-error"></div>
        </div>
        <div class="modal-foot">
          <button class="btn btn-ghost" data-close>关闭</button>
          <button class="btn btn-ghost" id="wegame-cancel" style="display:none">停止</button>
          <button class="btn btn-primary" id="wegame-start" disabled>开始转换</button>
        </div>
      </div>
    </div>`;
  let probe = null;
  let running = false;
  let unsubProgress = null;
  /*
   * link:done 的解绑器也必须留着。
   *
   * 这里以前是 `api.onLinkDone((payload) => {...})`，返回值直接丢掉 ——
   * 每打开一次这个弹窗就往 IPC 上多挂一个回调，旧闭包还持有已经销毁的 DOM
   * （phase/bar/linked/current/startButton 全是失效节点）。「重新检查」是
   * 关掉再打开，点几次就叠几个，越用越卡。同文件的 openLinkModal 与
   * openGameUpdateModal 都规规矩矩解绑了，只有这里漏了。
   */
  let unsubLinkDone = null;
  let currentJobId = null;
  openModal(html, {
    onClose: () => {
      if (unsubProgress) unsubProgress();
      if (unsubLinkDone) unsubLinkDone();
      if (running && currentJobId) api.servers.cancelLink(currentJobId).catch(() => {});
    },
  });
  const probeBox = document.querySelector('#wegame-probe');
  const progress = document.querySelector('#wegame-progress');
  const phase = document.querySelector('#wegame-phase');
  const count = document.querySelector('#wegame-count');
  const bar = document.querySelector('#wegame-bar');
  const linked = document.querySelector('#wegame-linked');
  const current = document.querySelector('#wegame-current');
  const error = document.querySelector('#wegame-error');
  const startButton = document.querySelector('#wegame-start');
  const cancelButton = document.querySelector('#wegame-cancel');

  function fmt(value) {
    return fmtBytes(Number(value) || 0);
  }

  (async () => {
    try {
      probe = await api.servers.weGameProbe();
    } catch (err) {
      probeBox.innerHTML = `<p class="field-error">${esc(err.message || '检查失败')}</p>`;
      return;
    }
    if (!probe.sourceReady) {
      probeBox.innerHTML = `
        <p class="field-error">先在启动器里把官方启动器版鸣潮配好（下载游戏或指定目录），再来转换。</p>`;
      return;
    }
    if (!probe.wegameFound) {
      probeBox.innerHTML = `
        <p class="field-error">没有找到 WeGame 的下载目录（WeGameApps\\downloading）。先确认 WeGame 已安装。</p>`;
      return;
    }
    if (!probe.targetExists) {
      probeBox.innerHTML = `
        <details class="sw-note-more" open>
          <summary>第一次用？跟着这三步走（点开看详细说明）</summary>
          <ol class="wegame-tutorial">
            <li><b>在 WeGame 里建下载任务</b>：打开 WeGame → 搜「鸣潮」进商店页 → 选「高清」→ 点一次「下载」，它会先创建下载目录（这一步不用等它下完）。</li>
            <li><b>暂停下载并完全退出 WeGame</b>：目录建出来后（就是下面显示的路径），把 WeGame 的下载暂停掉、整个退出（任务栏托盘里也退掉）——WeGame 开着时改它的目录可能被它拦。</li>
            <li><b>回到这里点「开始转换」</b>：启动器会把官方版的全部文件用硬链接放进 WeGame 的目录（同一块盘不占额外空间，几秒到几分钟），然后再打开 WeGame 点「继续下载」。</li>
          </ol>
          <p class="wegame-tutorial-note">⚠️ WeGame 之后显示的下载进度<b>不是在重下整个游戏</b>：它先逐个校验我们已经硬链过去的文件（秒过），然后只下载它自己的渠道登录件和<b>你的官服没装过的画质包</b>。比如官服只装了「流畅」，选「高清」它就会把高清包（约 40GB）补上——那部分是新增内容，不是重复下载。不想下高清就选「流畅」，补完的量最小。</p>
        </details>
        <p class="sw-note">${icon('alert', 'xs')}<span>WeGame 里还没有鸣潮的下载目录。确认上面第 1 步做完后，点下面的「重新检查」。</span></p>
        <p class="hint">WeGame 目录（应在这里出现）：<code>${esc(probe.targetRoot || '')}</code></p>`;
      const recheck = document.createElement('button');
      recheck.className = 'btn btn-ghost btn-sm';
      recheck.textContent = '重新检查';
      recheck.style.marginTop = '8px';
      recheck.addEventListener('click', async () => {
        recheck.disabled = true;
        probeBox.innerHTML = `<p class="sw-note">${icon('alert', 'xs')}<span>正在重新检查…</span></p>`;
        try {
          probe = await api.servers.weGameProbe();
        } catch (err) {
          probeBox.innerHTML = `<p class="field-error">${esc(err.message || '检查失败')}</p>`;
          return;
        }
        // 递归重画：直接再走一遍本弹窗的初始化逻辑
        closeModal();
        openWeGameConvertModal(gameId);
      });
      probeBox.appendChild(recheck);
      return;
    }
    probeBox.innerHTML = `
      <p><strong>官方版源目录</strong><br><code>${esc(probe.sourceRoot)}</code></p>
      <p><strong>WeGame 目标目录</strong><br><code>${esc(probe.targetRoot)}</code></p>
      <p class="sw-note">${icon('alert', 'xs')}<span>转换前先完全退出 WeGame 和游戏。文件会在同一块盘上建硬链接，不占额外空间、不复制内容；官方版一个字节都不会动。转换完回到 WeGame 点「继续下载」，它会自己补齐剩下的渠道件。<b>补完确认 WeGame 能正常进游戏后，官方启动器版和 WeGame 版想留哪个都可以，另一个可以卸载掉</b>——两边文件互为硬链接，卸载时只删自己那份的链接，不会动到另一边。</span></p>`;
    startButton.disabled = false;
  })();

  unsubProgress = api.onLinkProgress((payload) => {
    if (!payload || payload.gameId !== gameId || !running) return;
    progress.style.display = 'block';
    const percent = payload.total > 0 ? Math.min(100, (payload.processed / payload.total) * 100) : 0;
    bar.style.width = `${payload.phase === 'done' ? 100 : percent}%`;
    count.textContent = payload.total > 0 ? `${payload.processed} / ${payload.total}` : '';
    linked.textContent = `已硬链接 ${payload.linked || 0} 个文件`;
    current.textContent = payload.current || '';
    if (payload.phase === 'scan') phase.textContent = '正在扫描官方版客户端…';
    else if (payload.phase === 'link') phase.textContent = '正在硬链接进 WeGame 目录…';
    else if (payload.phase === 'done') phase.textContent = '转换完成';
    else phase.textContent = '处理中…';
  });

  cancelButton.addEventListener('click', async () => {
    if (currentJobId) await api.servers.cancelLink(currentJobId).catch(() => {});
  });

  startButton.addEventListener('click', async () => {
    if (!probe || running) return;
    running = true;
    error.textContent = '';
    startButton.disabled = true;
    cancelButton.style.display = '';
    progress.style.display = 'block';
    phase.textContent = '准备中…';
    try {
      const result = await api.servers.weGameConvert({
        sourceRoot: probe.sourceRoot,
        targetRoot: probe.targetRoot,
      });
      currentJobId = result.jobId || null;
    } catch (err) {
      running = false;
      cancelButton.style.display = 'none';
      progress.style.display = 'none';
      error.textContent = err.message || '转换失败';
      startButton.disabled = false;
    }
  });

  unsubLinkDone = api.onLinkDone((payload) => {
    if (!payload || payload.gameId !== gameId || !running) return;
    running = false;
    cancelButton.style.display = 'none';
    currentJobId = null;
    if (payload.ok) {
      phase.textContent = '转换完成';
      bar.style.width = '100%';
      linked.textContent = `已硬链接 ${payload.linked || 0} 个文件 · 转换完成`;
      current.textContent = '回到 WeGame 点「继续下载」，补齐渠道件后就能从 WeGame 启动了。确认 WeGame 能正常进游戏后，官方启动器版可以卸载（两边是硬链接，互不影响）。';
      startButton.textContent = '完成';
      startButton.disabled = false;
      startButton.onclick = () => closeModal();
    } else {
      error.textContent = payload.error || '转换失败';
      progress.style.display = 'none';
      startButton.disabled = false;
    }
  });
}

export function openNewsModal(id) {
  const post = state.news.find((item) => item.id === id);
  if (!post) return;
  const body = (post.body || [])
    .map((line, index) => {
      if (line.startsWith('## ')) return `<h3>${esc(line.slice(3))}</h3>`;
      return `<p class="${index === 0 ? 'lead' : ''}">${esc(line)}</p>`;
    })
    .join('');
  const html = `
    <div class="modal-backdrop" data-backdrop>
      <div class="modal article" role="dialog" aria-modal="true">
        <div class="modal-head">
          <div>
            <div class="eyebrow" style="margin-bottom:8px">${esc(post.tag)}</div>
            <h2>${esc(post.title)}</h2>
          </div>
          <button class="modal-close" data-close title="关闭">${icon('x')}</button>
        </div>
        <div class="article-body">
          <div class="meta">
            <span>${formatDate(post.date)}</span>
            <span style="width:2px;height:2px;border-radius:50%;background:currentColor"></span>
            <span>${esc(post.readTime || '')}</span>
          </div>
          ${newsFigure(post)}
          ${body}
        </div>
        <div class="modal-foot">
          <button class="btn btn-ghost" data-close>关闭</button>
        </div>
      </div>
    </div>`;
  openModal(html);
}

export function openDeepScanPicker(gameId) {
  const game = gameId ? state.games.find((g) => g.id === gameId) : null;
  const dsAbort = { aborted: false };

  openModal(
    `
    <div class="modal-backdrop" data-backdrop>
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-head">
          <div>
            <h2>全盘扫描结果</h2>
            <p class="modal-sub">${
              game ? esc(game.name) : '所有游戏'
            }：快速路径没找到客户端，已扫描所有固定盘。勾选要添加的客户端，点「添加」写入。</p>
          </div>
          <button class="modal-close" data-close title="关闭">${icon('x')}</button>
        </div>
        <div class="modal-body">
          <div id="ds-loading" class="ds-loading">${icon('refresh')}正在扫描所有盘，可能需要一两分钟…</div>
          <div id="ds-error" class="field-error" hidden></div>
          <div id="ds-list" hidden></div>
        </div>
        <div class="modal-foot">
          <button class="btn btn-ghost" id="ds-select-all">全选</button>
          <button class="btn btn-ghost" data-close>取消</button>
          <button class="btn btn-primary" id="ds-apply" disabled>添加</button>
        </div>
      </div>
    </div>`,
    {
      onClose: () => {
        dsAbort.aborted = true;
      },
    }
  );

  const loading = document.querySelector('#ds-loading');
  const errorBox = document.querySelector('#ds-error');
  const list = document.querySelector('#ds-list');
  const applyBtn = document.querySelector('#ds-apply');
  const selectAllBtn = document.querySelector('#ds-select-all');

  let candidates = [];
  const selected = new Set();

  const renderList = () => {
    if (!candidates.length) {
      list.innerHTML = `<p class="hint">没有扫到任何已知游戏的客户端。可以手动选路径，或稍后再试。</p>`;
      return;
    }
    list.innerHTML = candidates
      .map((item, index) => {
        const gameName =
          (state.games.find((g) => g.builtinKey === item.gameKey) || {}).name || item.gameKey;
        const channel = item.channel ? esc(item.channel) : '未识别';
        const size = item.size ? formatSize(item.size) : '—';
        const pathShort = esc(
          item.exePath.length > 46 ? `…${item.exePath.slice(-44)}` : item.exePath
        );
        return `
          <label class="ds-item">
            <input type="checkbox" class="ds-check" data-index="${index}" ${
              selected.has(index) ? 'checked' : ''
            }>
            <div class="ds-item-main">
              <div class="ds-item-title"><strong>${esc(gameName)}</strong><span class="st-chip">${channel}</span></div>
              <div class="ds-item-path" title="${esc(item.exePath)}">${pathShort}</div>
              <div class="ds-item-meta">
                <span>${esc(item.exe)}</span>
                <span>${size}</span>
                <span class="ds-md5" title="${esc(item.md5)}">${esc(item.md5.slice(0, 10))}…</span>
              </div>
            </div>
          </label>`;
      })
      .join('');
    list.querySelectorAll('.ds-check').forEach((cb) => {
      cb.addEventListener('change', () => {
        const index = Number(cb.dataset.index);
        if (cb.checked) selected.add(index);
        else selected.delete(index);
        applyBtn.disabled = selected.size === 0;
      });
    });
  };

  (async () => {
    loading.style.display = '';
    list.hidden = true;
    try {
      const result = await api.games.deepScan();
      if (dsAbort.aborted) return;
      loading.style.display = 'none';
      if (!result || !result.ok) {
        errorBox.hidden = false;
        errorBox.textContent = (result && result.error) || '全盘扫描失败';
        list.hidden = false;
        return;
      }
      candidates = (result.results || []).filter((item) => item && item.exePath);
      renderList();
      list.hidden = false;
      applyBtn.disabled = candidates.length === 0;
    } catch (error) {
      if (dsAbort.aborted) return;
      loading.style.display = 'none';
      errorBox.hidden = false;
      errorBox.textContent = humanError(error);
      list.hidden = false;
    }
  })();

  selectAllBtn.addEventListener('click', () => {
    if (candidates.length && selected.size === candidates.length) {
      selected.clear();
    } else {
      candidates.forEach((_, index) => selected.add(index));
    }
    renderList();
    applyBtn.disabled = selected.size === 0;
  });

  applyBtn.addEventListener('click', async () => {
    const items = candidates
      .filter((_, index) => selected.has(index))
      .map((item) => ({ gameKey: item.gameKey, exePath: item.exePath, channel: item.channel }));
    if (!items.length) return;
    applyBtn.disabled = true;
    applyBtn.textContent = '写入中…';
    try {
      const result = await api.games.applyDeepScan(items);
      if (result && result.ok) {
        const count = (result.updated || []).length;
        toast(count ? `已添加 ${count} 个客户端` : '没有可添加的客户端', count ? 'success' : 'info');
        closeModal();
      } else {
        toast((result && result.error) || '写入失败', 'error');
        applyBtn.disabled = false;
        applyBtn.textContent = '添加';
      }
    } catch (error) {
      toast(humanError(error), 'error');
      applyBtn.disabled = false;
      applyBtn.textContent = '添加';
    }
  });
}


/* ------------------------------------------------------------------ */
/* 可变绑定写入器                                                     */
/*                                                                    */
/* 这些变量在原经典脚本里会被别的文件直接赋值。ES Module 的 import 是  */
/* 只读绑定，赋值会抛 "Cannot assign to import"，所以给每个变量生成一  */
/* 个 setter，写入点改调 setter。读取点不动 —— import 的值是实时的。  */
/* ------------------------------------------------------------------ */
export function __set_taskModalGuard(v) { taskModalGuard = v; return v; }
export function __set_hiddenTaskModalClose(v) { hiddenTaskModalClose = v; return v; }
