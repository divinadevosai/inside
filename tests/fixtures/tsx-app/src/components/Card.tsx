import { h, Fragment } from '@/h';

interface CardProps {
  title: string;
  price?: number;
}

export function Card({ title, price }: CardProps) {
  const label: string = price === undefined ? 'free' : '£' + price.toFixed(2);
  return (
    <div>
      <b>{title}</b>
      <>{label}</>
    </div>
  );
}

export function Broken({ user }: { user?: { name: string } }) {
  return <p>{user!.name}</p>;
}
