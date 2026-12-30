import Image from "next/image";

export default function HomePage() {
  return (
    <main>
      <h1>Storefront</h1>
      <Image src="/hero.png" alt="Summer collection hero banner" width={1200} height={600} />
      <img src="/badge.svg" alt="Verified quality badge" />
    </main>
  );
}
