import {
  SearchQuery,
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  replaceAll,
  replaceNext,
  selectMatches,
  setSearchQuery,
} from "@codemirror/search";
import type { EditorView, Panel, ViewUpdate } from "@codemirror/view";

/**
 * Custom CodeMirror 6 in-file search/replace panel with an inline Clear button
 * for the search query and theme-matched controls.
 */
export function createInkshineSearchPanel(view: EditorView): Panel {
  let query = getSearchQuery(view.state);

  const dom = document.createElement("div");
  dom.className = "cm-search ink-cm-search";

  const findRow = document.createElement("div");
  findRow.className = "ink-cm-search-row";

  const findWrap = document.createElement("span");
  findWrap.className = "ink-cm-search-input-wrap";

  const searchInput = document.createElement("input");
  searchInput.type = "text";
  searchInput.className = "cm-textfield ink-cm-search-input";
  searchInput.name = "search";
  searchInput.placeholder = "Find in file…";
  searchInput.setAttribute("aria-label", "Find in file");
  searchInput.setAttribute("main-field", "true");
  searchInput.value = query.search;

  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "ink-cm-search-clear";
  clearBtn.name = "clear";
  clearBtn.textContent = "×";
  clearBtn.title = "Clear search";
  clearBtn.setAttribute("aria-label", "Clear search");

  findWrap.append(searchInput, clearBtn);

  const makeButton = (
    name: string,
    label: string,
    title: string,
    onClick: () => void,
  ): HTMLButtonElement => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cm-button ink-cm-search-btn";
    btn.name = name;
    btn.textContent = label;
    btn.title = title;
    btn.addEventListener("click", onClick);
    return btn;
  };

  const makeToggle = (name: string, label: string, title: string, checked: boolean) => {
    const labelEl = document.createElement("label");
    labelEl.className = "ink-cm-search-toggle";
    labelEl.title = title;
    const input = document.createElement("input");
    input.type = "checkbox";
    input.name = name;
    input.checked = checked;
    input.addEventListener("change", commit);
    const text = document.createElement("span");
    text.textContent = label;
    labelEl.append(input, text);
    return { labelEl, input };
  };

  const nextBtn = makeButton("next", "Next", "Next match (Enter)", () => findNext(view));
  const prevBtn = makeButton("prev", "Prev", "Previous match (Shift+Enter)", () =>
    findPrevious(view),
  );
  const allBtn = makeButton("select", "All", "Select all matches", () => selectMatches(view));

  const caseToggle = makeToggle("case", "Aa", "Match case", query.caseSensitive);
  const reToggle = makeToggle("re", ".*", "Regular expression", query.regexp);
  const wordToggle = makeToggle("word", "ab", "Match whole word", query.wholeWord);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.name = "close";
  closeBtn.className = "ink-cm-search-close";
  closeBtn.textContent = "×";
  closeBtn.title = "Close search (Esc)";
  closeBtn.setAttribute("aria-label", "Close search");
  closeBtn.addEventListener("click", () => closeSearchPanel(view));

  findRow.append(
    findWrap,
    nextBtn,
    prevBtn,
    allBtn,
    caseToggle.labelEl,
    reToggle.labelEl,
    wordToggle.labelEl,
    closeBtn,
  );
  dom.append(findRow);

  const replaceInput = document.createElement("input");
  replaceInput.type = "text";
  replaceInput.className = "cm-textfield ink-cm-search-input";
  replaceInput.name = "replace";
  replaceInput.placeholder = "Replace…";
  replaceInput.setAttribute("aria-label", "Replace");
  replaceInput.value = query.replace;

  let replaceRow: HTMLDivElement | null = null;
  if (!view.state.readOnly) {
    replaceRow = document.createElement("div");
    replaceRow.className = "ink-cm-search-row";
    const replaceBtn = makeButton("replace", "Replace", "Replace next match", () =>
      replaceNext(view),
    );
    const replaceAllBtn = makeButton("replaceAll", "Replace all", "Replace all matches", () =>
      replaceAll(view),
    );
    replaceRow.append(replaceInput, replaceBtn, replaceAllBtn);
    dom.append(replaceRow);
  }

  function syncClearVisibility() {
    clearBtn.hidden = searchInput.value.length === 0;
  }

  function commit() {
    const next = new SearchQuery({
      search: searchInput.value,
      caseSensitive: caseToggle.input.checked,
      regexp: reToggle.input.checked,
      wholeWord: wordToggle.input.checked,
      replace: replaceInput.value,
    });
    if (!next.eq(query)) {
      query = next;
      view.dispatch({ effects: setSearchQuery.of(next) });
    }
    syncClearVisibility();
  }

  searchInput.addEventListener("input", commit);
  replaceInput.addEventListener("input", commit);

  clearBtn.addEventListener("click", () => {
    searchInput.value = "";
    commit();
    searchInput.focus();
  });

  dom.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      closeSearchPanel(view);
    } else if (
      event.key === "Enter" &&
      (event.target === searchInput || event.target === replaceInput)
    ) {
      event.preventDefault();
      if (event.target === replaceInput) {
        replaceNext(view);
      } else if (event.shiftKey) {
        findPrevious(view);
      } else {
        findNext(view);
      }
    }
  });

  syncClearVisibility();

  return {
    dom,
    top: true,
    mount() {
      searchInput.focus();
      searchInput.select();
    },
    update(update: ViewUpdate) {
      for (const tr of update.transactions) {
        for (const effect of tr.effects) {
          if (effect.is(setSearchQuery) && !effect.value.eq(query)) {
            query = effect.value;
            if (searchInput.value !== query.search) searchInput.value = query.search;
            if (replaceInput.value !== query.replace) replaceInput.value = query.replace;
            caseToggle.input.checked = query.caseSensitive;
            reToggle.input.checked = query.regexp;
            wordToggle.input.checked = query.wholeWord;
            syncClearVisibility();
          }
        }
      }
    },
  };
}
