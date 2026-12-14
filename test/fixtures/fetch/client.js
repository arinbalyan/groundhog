async function main() {
  const base = "http://server:4500";

  const json = await fetch(`${base}/json`);
  groundhog.check("fetch status", json.status === 200);
  groundhog.check("fetch json", (await json.json()).ok === true);

  const echo = await fetch(`${base}/echo`, { method: "POST", body: "hello" });
  groundhog.check("fetch post", (await echo.text()) === "echo:POST:hello");

  const redirect = await fetch(`${base}/redirect`);
  groundhog.check("fetch follows redirect", redirect.status === 200 && redirect.redirected === true);

  const missing = await fetch(`${base}/nope`);
  groundhog.check("fetch 404", missing.status === 404 && (await missing.text()) === "missing");
  process.exit(0);
}

main();
