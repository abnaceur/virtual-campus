(() => {
  const layoutFixStylesheet = document.createElement("link");
  layoutFixStylesheet.rel = "stylesheet";
  layoutFixStylesheet.href = "/public/admin-layout-fix.css";
  document.head.append(layoutFixStylesheet);

  const body = document.body;
  const drawer = document.getElementById("admin-navigation");
  const openButton = document.querySelector("[data-nav-open