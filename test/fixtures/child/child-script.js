const [argument] = process.argv.slice(2);
if (argument === "fail") {
  console.error("child failing");
  process.exit(1);
}
console.log(`child:${argument}`);
