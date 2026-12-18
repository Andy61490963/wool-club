import { defineRailway, project, service, volume } from "railway/iac";

export default defineRailway(() => {
  const web = service("web", {
    start: "node server.js",
    healthcheck: "/healthz",
    replicas: 1,
    volumeMounts: {
      "/data": volume("wool-data", { region: "ams", sizeMB: 500 }),
    },
  });

  return project("wool", {
    // 登入憑證與寄信設定只存在 Railway，不由此檔覆寫或移除。
    variables: { managed: false },
    resources: [web],
  });
});
