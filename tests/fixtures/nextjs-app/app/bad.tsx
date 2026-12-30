import Image from "next/image";

export default function BadPage() {
  return (
    <main>
      <h1>Storefront</h1>
      <Image src="/hero.png" width={1200} height={600} />
      <img src="/badge.svg" />
    </main>
  );
}
