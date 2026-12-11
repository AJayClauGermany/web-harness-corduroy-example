<script>
  let { name, size = 18, stroke = 1.75 } = $props();
  const paths = {
    file: "M5 3h9l5 5v13H5z M14 3v6h5 M8 13h8 M8 17h6",
    chat: "M3 4h18v13H9l-5 4v-4H3z M7 9h10 M7 13h6",
    log: "M4 3h16v18H4z M7 8l1 1 2-2 M12 8h5 M7 14l1 1 2-2 M12 14h5",
    folder: "M3 6h7l2 2h9v12H3z M3 8v-4h7l2 2h8v2",
    chip: "M6 6h12v12H6z M9 9h6v6H9z M9 2v4m6-4v4M9 18v4m6-4v4M2 9h4m-4 6h4m12-6h4m-4 6h4",
    cpu: "M5 5h14v14H5z M9 9h6v6H9z M8 2v3m4-3v3m4-3v3M8 19v3m4-3v3m4-3v3M2 8h3m-3 4h3m-3 4h3m14-8h3m-3 4h3m-3 4h3",
    key: "M13 5a6 6 0 1 1-2 8L5 19H2v-3l7-7a6 6 0 0 1 4-4z M15 8h.01",
    sliders: "M3 6h6m4 0h8M3 17h11m4 0h3 M9 3h4v6H9z M14 14h4v6h-4z",
    box: "m12 3 9 5v9l-9 5-9-5V8z M3 8l9 5 9-5 M12 13v9",
    expand: "M14 4h6v6 M20 4l-7 7 M10 20H4v-6 M4 20l7-7",
    arrow: "M4 12h15m-6-6 6 6-6 6",
    up: "M12 19V5m-6 6 6-6 6 6",
    plus: "M12 5v14M5 12h14",
    close: "m6 6 12 12M18 6 6 18",
    book: "M3 5c4-1 6 0 9 2 3-2 5-3 9-2v14c-4-1-6 0-9 2-3-2-5-3-9-2z M12 7v14",
    grid: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
    terminal: "M3 4h18v16H3z M6 8l4 4-4 4 M13 16h4",
    lock: "M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3 M12 14v3",
    down: "m6 9 6 6 6-6",
    right: "m9 6 6 6-6 6",
    edit: "m4 16 12-12 4 4L8 20l-5 1z M14 6l4 4",
    braces: "M9 3H7v6l-3 3 3 3v6h2 M15 3h2v6l3 3-3 3v6h-2",
    clock: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z M12 6v6l4 2",
    check: "m4 12 5 5L20 6",
    alert: "m12 3 10 18H2z M12 9v4m0 3h.01",
    activity: "M2 12h5l3-8 4 16 3-8h5",
    play: "m7 4 13 8-13 8z",
    inbox: "M4 6h16l2 11v3H2v-3z M2 15h6l2 3h4l2-3h6",
    plug: "m9 4 3 3m3-9 0 0 M15 8l4 4-6 6H8l-2-2v-4l6-6z M17 10l4-4 M11 15l-7 7",
    network: "M9 3h6v5H9z M3 16h6v5H3z M15 16h6v5h-6z M12 8v4 M6 16v-4h12v4",
    brand: "M20 4H9l-6 8 6 8h11 M20 8h-9l-3 4 3 4h9 M19 12h-7",
  };
</script>

<svg
  aria-hidden="true"
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width={stroke}
  stroke-linecap="round"
  stroke-linejoin="round"><path d={paths[name]} /></svg
>
