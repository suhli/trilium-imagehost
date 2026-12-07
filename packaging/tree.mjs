// Tree metadata follows packages/trilium-core/src/services/export/zip.ts at v0.108.0.
const APP_ID = "trilium-imagehost"
const rel = (name, value) => ({ type: "relation", name, value })
const label = (name, value) => ({ type: "label", name, value })
export function tree(frontend, backend, version = "0.2.0") {
  return {
    title: "ImageHost",
    id: "IHRoot000001",
    attrs: [label("imageHostApp", APP_ID), label("imageHostVersion", version), label("imageHostRole", "app")],
    children: [
      {
        title: "Dashboard",
        id: "IHDash000001",
        type: "render",
        mime: "",
        file: "Dashboard.render",
        body: "",
        attrs: [label("imageHostApp", APP_ID), label("imageHostRole", "dashboard"), rel("renderNote", "IHHtml000001")]
      },
      {
        title: "Runtime",
        id: "IHRuntime001",
        attrs: [label("imageHostApp", APP_ID), label("imageHostVersion", version), label("imageHostRole", "runtime")],
        children: [
          {
            title: "HTML",
            id: "IHHtml000001",
            type: "code",
            mime: "text/html",
            file: "HTML.html",
            body: '<div data-imagehost></div>',
            attrs: [label("imageHostRole", "html")],
            children: [
              {
                title: "Frontend",
                id: "IHFront00001",
                type: "code",
                mime: "application/javascript;env=frontend",
                file: "Frontend.js",
                body: frontend,
                attrs: [label("imageHostRole", "frontend"), label("imageHostVersion", version)],
                children: [
                  {
                    title: "ImageHostService",
                    id: "IHBack000001",
                    type: "code",
                    mime: "application/javascript;env=backend",
                    file: "ImageHostService.js",
                    body: backend,
                    attrs: [label("imageHostRole", "backend"), label("imageHostVersion", version), rel("imageHostData", "IHData000001")]
                  }
                ]
              }
            ]
          }
        ]
      },
      {
        title: "Data",
        id: "IHData000001",
        attrs: [label("imageHostApp", APP_ID), label("imageHostRole", "data"), label("imageHostSchema", "2")],
        children: [
          {
            title: "Settings",
            id: "IHSettings01",
            type: "code",
            mime: "application/json",
            file: "Settings.json",
            body: '{"schema":2,"value":{}}',
            attrs: [label("imageHostRole", "settings")]
          },
          ...["Instances", "History"].map((title, n) => ({
            title,
            id: ["IHInstance01", "IHHistory001"][n],
            file: title + ".html",
            body: "",
            attrs: [label("imageHostRole", title.toLowerCase())]
          }))
        ]
      }
    ]
  }
}
