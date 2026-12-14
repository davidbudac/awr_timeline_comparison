/* Enhance the single-report rail in place. Keep links as direct children:
   railViews, the status counts and the scrollspy all use the original nodes. */
window.AWR_initRail = function (nav, viewOf) {
  const list = nav.querySelector(".rail-list");
  const groups = [];
  for (const el of list.children) {
    if (el.tagName === "B") {
      const name = el.textContent;
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = name;
      const count = document.createElement("small");
      button.append(count);
      el.replaceChildren(button);
      const group = {el, name, button, count, links: [], open: name === "Overview" || name === "Summary"};
      groups.push(group);
      button.onclick = () => {
        group.open = !group.open;
        render();
      };
    } else if (el.matches("a:not(.more-sections)")) {
      groups[groups.length - 1].links.push(el);
    }
  }

  // Keep the search and return controls accessible throughout long lists.
  list.insertAdjacentHTML("afterbegin", '<div class="rail-jump">'
    + '<input type="search" placeholder="Find section&hellip;" aria-label="Find section" autocomplete="off">'
    + '<button type="button" class="rail-back" hidden></button>'
    + '<span hidden role="status">No matching sections</span></div>');
  const controls = list.firstElementChild;
  const search = controls.querySelector("input");
  const back = controls.querySelector("button");
  const empty = controls.querySelector("span");
  const more = list.querySelector(".more-sections");
  const menu = nav.querySelector("#rail-menu-btn");
  const stack = [];
  const topButton = document.createElement("button");
  topButton.id = "navtop";
  topButton.type = "button";
  topButton.textContent = "\u2191 Top";
  document.body.append(topButton);

  function render() {
    const query = search.value.trim().toLowerCase();
    let matches = 0;
    for (const group of groups) {
      let count = 0;
      const expanded = group.open || !!query;
      for (const link of group.links) {
        const match = (group.name + " " + link.dataset.label).toLowerCase().includes(query);
        if (match && !link.hidden) count++;
        // Leave the native hidden flag to sections with no data.
        link.classList.toggle("rail-hide", !expanded || !match);
      }
      group.el.classList.toggle("rail-hide", !count);
      group.el.classList.toggle("rail-here", !expanded && group.links.some(a => a.matches(".on")));
      group.button.setAttribute("aria-expanded", String(expanded));
      group.button.disabled = !!query;
      group.count.textContent = count;
      matches += count;
    }
    if (more) more.classList.toggle("rail-hide", !!query);
    empty.hidden = !!matches;
    back.hidden = !stack.length;
    if (stack.length) back.textContent = "\u2190 Back to " + stack[stack.length - 1].name;
  }

  function follow() {
    if (search.value) return;
    const active = list.querySelector("a.on");
    const group = groups.find(g => g.links.includes(active));
    if (group) group.open = true;
    render();
    if (!active || !active.offsetWidth) return;
    const item = active.getBoundingClientRect(), box = list.getBoundingClientRect();
    if (item.top < controls.getBoundingClientRect().bottom || item.bottom > box.bottom) {
      list.scrollTop += item.top - box.top - controls.offsetHeight - 42;
    }
  }

  function updateView() {
    const names = {summary: "Summary", timeline: "Timeline", all: "All sections"};
    for (const link of list.querySelectorAll("a[data-label]")) {
      if (link.matches(".vdim")) {
        const dest = viewOf(document.getElementById(link.hash.slice(1)));
        link.title = "Opens " + names[dest];
        link.setAttribute("aria-description", link.title);
      } else if (link.hasAttribute("aria-description")) {
        link.removeAttribute("title");
        link.removeAttribute("aria-description");
      }
    }
    render();
  }

  search.oninput = () => {
    if (!search.value) return follow();
    render();
    list.scrollTop = 0;
  };
  search.onkeydown = event => {
    if (event.key === "Escape") {
      event.stopPropagation();
      search.value = "";
      follow();
    } else if (event.key === "Enter" && search.value.trim()) {
      const first = list.querySelector("a[data-label]:not(.rail-hide):not([hidden])");
      if (first) first.click();
    }
  };

  function remember() {
    const active = list.querySelector("a.on");
    const anchor = active && document.getElementById(active.hash.slice(1));
    // A detail panel opened above the old position can change its absolute Y.
    stack.push({
      view: document.body.dataset.view, hash: location.hash, y: window.scrollY,
      name: active ? active.dataset.label : "report", anchor,
      offset: anchor && anchor.getBoundingClientRect().top
    });
    if (stack.length > 50) stack.shift();
    search.value = "";
    render();
  }

  back.onclick = () => {
    const state = stack.pop();
    nav.classList.remove("menu-open");
    menu.setAttribute("aria-expanded", "false");
    if (document.body.dataset.view !== state.view) window.AWR_setView(state.view, true);
    try { history.replaceState(null, "", location.pathname + location.search + state.hash); } catch (_) {}
    render();
    const ref = state.anchor;
    const y = ref && ref.getClientRects().length
      ? window.scrollY + ref.getBoundingClientRect().top - state.offset : state.y;
    window.scrollTo(0, y);
  };
  topButton.onclick = () => { remember(); window.scrollTo(0, 0); };
  function showTop() { topButton.hidden = window.scrollY < 600; }
  window.addEventListener("scroll", showTop, {passive: true});
  showTop();
  menu.addEventListener("click", follow);
  document.addEventListener("awr:view", updateView);
  nav.addEventListener("awr:section", follow);
  updateView();
  follow();
  return remember;
};
