import { createServer as createViteServer } from "vite";
import { app } from "./server";

const vite = await createViteServer({
  server: { middlewareMode: true },
  appType: "spa",
});

app.use(vite.middlewares);

const port = Number(process.env.PORT || 3000);
app.listen(port, "0.0.0.0", () => {
  console.log(`CryptoAnalyzer development server: http://localhost:${port}`);
});
