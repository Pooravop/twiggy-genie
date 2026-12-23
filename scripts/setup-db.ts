import { runMigrations } from "../src/db/index";
import { seedCatalogue } from "../src/db/seed";

async function main() {
  await runMigrations();
  const result = await seedCatalogue();
  if (result.skipped) console.log(`catalogue already loaded (${result.restaurants} restaurants)`);
  else console.log(`loaded ${result.restaurants} restaurants and ${result.dishes} dishes`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
