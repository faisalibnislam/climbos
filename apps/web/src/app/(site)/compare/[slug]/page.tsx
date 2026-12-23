import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Article } from "@/site/blog/article";
import { ART } from "@/site/blog/compare-art";
import { COMPARE } from "@/site/blog/posts";
import { metaOf } from "@/site/seo";

type Props = { params: Promise<{ slug: string }> };
export const dynamicParams = false;
export const generateStaticParams = () => COMPARE.map(({ slug }) => ({ slug }));
const find = async ({ params }: Props) => { const { slug } = await params; return COMPARE.find((p) => p.slug === slug) ?? notFound(); };
export async function generateMetadata(p: Props): Promise<Metadata> { const x = await find(p); return metaOf({ path: `/compare/${x.slug}`, title: x.title, description: x.description }, `/blog/${ART[x.slug]}.jpg`, true); }
export default async function Page(p: Props) { const x = await find(p); return <Article p={x} base="/compare" all="All comparisons" art={`/blog/${ART[x.slug]}.webp`} />; }
