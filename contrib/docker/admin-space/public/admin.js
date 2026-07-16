(() => {
  const layoutFixStylesheet = document.createElement("link");
  layoutFixStylesheet.rel = "stylesheet";
  layoutFixStylesheet.href = "/public/admin-layout-fix.css";
  document.head.append(layoutFixStylesheet);

  const body = document.body;
  const drawer = document.getElementById("admin-navigation");
  const openButton = document.querySelector("[data-nav-open]");
  const closeButtons = document.querySelectorAll("[data-nav-close]");
  const collapseButton = document.querySelector("[data-sidebar-collapse]");
  const pageModal = document.querySelector("[data-page-modal]");
  let returnFocus = null;

  const focusableSelector = "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex=\"-1\"])";
  const drawerIsOpen = () => body.classList.contains("nav-open");
  const sidebarIsCollapsed = () => body.classList.contains("sidebar-collapsed");

  function setSidebarCollapsed(collapsed, persist = true) {
    body.classList.toggle("sidebar-collapsed", collapsed);
    collapseButton?.setAttribute("aria-expanded", String(!collapsed));
    collapseButton?.setAttribute("aria-label", collapsed ? "Expand sidebar" : "Collapse sidebar");
    collapseButton?.setAttribute("title", collapsed ? "Expand sidebar" : "Collapse sidebar");
    if (persist) {
      try { localStorage.setItem("1122-admin-sidebar-collapsed", String(collapsed)); } catch {}
    }
  }

  if (collapseButton) {
    let saved = false;
    try { saved = localStorage.getItem("1122-admin-sidebar-collapsed") === "true"; } catch {}
    setSidebarCollapsed(saved, false);
    collapseButton.addEventListener("click", () => setSidebarCollapsed(!sidebarIsCollapsed()));
  }

  if (pageModal) {
    body.classList.add("page-modal-open");
    drawer?.setAttribute("inert", "");
    document.querySelector(".topbar")?.setAttribute("inert", "");
    const modalFocusable = [...pageModal.querySelectorAll(focusableSelector)];
    (pageModal.querySelector("[autofocus]") || modalFocusable[0])?.focus();
    pageModal.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        return;
      }
      if (event.key !== "Tab" || !modalFocusable.length) return;
      const first = modalFocusable[0];
      const last = modalFocusable[modalFocusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    });
  }

  function closeDrawer() {
    if (!drawerIsOpen()) return;
    body.classList.remove("nav-open");
    openButton?.setAttribute("aria-expanded", "false");
    returnFocus?.focus();
  }

  function openDrawer() {
    if (!drawer) return;
    returnFocus = document.activeElement;
    body.classList.add("nav-open");
    openButton?.setAttribute("aria-expanded", "true");
    const firstFocusable = drawer.querySelector(focusableSelector);
    (firstFocusable || drawer).focus();
  }

  openButton?.addEventListener("click", openDrawer);
  closeButtons.forEach((button) => button.addEventListener("click", closeDrawer));
  drawer?.querySelectorAll("a").forEach((link) => link.addEventListener("click", closeDrawer));

  document.addEventListener("keydown", (event) => {
    if (!drawerIsOpen()) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closeDrawer();
      return;
    }
    if (event.key !== "Tab" || !drawer) return;
    const focusable = [...drawer.querySelectorAll(focusableSelector)];
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  const desktopQuery = window.matchMedia("(min-width: 901px)");
  desktopQuery.addEventListener?.("change", (event) => {
    if (event.matches) closeDrawer();
  });

  document.querySelectorAll("form").forEach((form) => {
    form.addEventListener("submit", () => {
      const submitter = form.querySelector("button[type=submit], button:not([type]), input[type=submit]");
      if (!submitter || submitter.disabled) return;
      submitter.setAttribute("aria-disabled", "true");
      submitter.classList.add("is-loading");
      window.setTimeout(() => { submitter.disabled = true; }, 0);
    });
  });

  document.querySelectorAll("[data-copy]").forEach((button) => {
    button.addEventListener("click", async () => {
      const value = button.dataset.copy || "";
      try {
        await navigator.clipboard.writeText(value);
        const original = button.textContent;
        button.textContent = "Copied";
        button.setAttribute("aria-label", `Copied: ${value}`);
        window.setTimeout(() => {
          button.textContent = original;
          button.setAttribute("aria-label", `Copy ${value}`);
        }, 1800);
      } catch {
        const input = document.createElement("textarea");
        input.value = value;
        input.setAttribute("readonly", "");
        input.className = "sr-only";
        document.body.append(input);
        input.select();
        document.execCommand("copy");
        input.remove();
      }
    });
  });
})();
