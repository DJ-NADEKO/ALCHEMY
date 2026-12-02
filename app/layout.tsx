import "./style.css";
export const metadata = {
  title: "ALCHEMY | 現物市場",
  description: "日本円建て現物市場の研究ダッシュボード",
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ja">
      <body>{children}</body>
    </html>
  );
}
