/* The Copperline Eatery, direction B. Small helpers only; every page reads fine without this file. */
(function () {
  "use strict";

  /* 1. Today's hours. The regular week only (source: src/data/restaurant.ts). */
  var week = {
    Monday: "6 a.m. to 2 p.m.",
    Tuesday: "6 a.m. to 2 p.m.",
    Wednesday: "6 a.m. to 2 p.m.",
    Thursday: "6 a.m. to 2 p.m.",
    Friday: "6 a.m. to 2 p.m.",
    Saturday: "6 a.m. to 1:30 p.m.",
    Sunday: "7 a.m. to 1 p.m."
  };
  var day;
  try {
    day = new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: "America/New_York" }).format(new Date());
  } catch (e) {
    day = Object.keys(week)[(new Date().getDay() + 6) % 7];
  }
  if (week[day]) {
    document.querySelectorAll("[data-today-term]").forEach(function (el) {
      el.textContent = "Today";
    });
    document.querySelectorAll("[data-today]").forEach(function (el) {
      el.textContent = (el.getAttribute("data-today") === "day" ? day + ", " : "") + week[day];
    });
    document.querySelectorAll("tr[data-days]").forEach(function (row) {
      if (row.getAttribute("data-days").split(" ").indexOf(day) !== -1) {
        row.classList.add("is-today");
      }
    });
  }

  /* 2. The two fold-out panels (site navigation, menu index): close on Escape and after a link is followed. */
  var panels = document.querySelectorAll("details.nav-phone, details.index");
  panels.forEach(function (d) {
    d.addEventListener("click", function (ev) {
      if (ev.target.closest && ev.target.closest("a")) {
        d.removeAttribute("open");
      }
    });
  });
  document.addEventListener("keydown", function (ev) {
    if (ev.key === "Escape") {
      panels.forEach(function (d) {
        if (d.hasAttribute("open")) {
          d.removeAttribute("open");
          var s = d.querySelector("summary");
          if (s) s.focus();
        }
      });
    }
  });

  /* 3. Menu page: mark which part of the menu is on screen in the sticky bar. */
  var links = document.querySelectorAll(".jump [data-group]");
  if (links.length && "IntersectionObserver" in window) {
    var seen = {};
    var mark = function () {
      var current = null;
      links.forEach(function (a) {
        if (seen[a.getAttribute("data-group")]) current = current || a;
      });
      links.forEach(function (a) {
        if (a === current) a.setAttribute("aria-current", "true");
        else a.removeAttribute("aria-current");
      });
    };
    var io = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (en) {
          seen[en.target.id] = en.isIntersecting;
        });
        mark();
      },
      { rootMargin: "-20% 0px -60% 0px" }
    );
    links.forEach(function (a) {
      var g = document.getElementById(a.getAttribute("data-group"));
      if (g) io.observe(g);
    });
  }
})();
