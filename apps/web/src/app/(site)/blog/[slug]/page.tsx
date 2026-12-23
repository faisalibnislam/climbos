import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Article } from "@/site/blog/article";
import { POSTS } from "@/site/blog/posts";
import { metaOf } from "@/site/seo";

type Props = { params: Promise<{ slug: string }> };
export const dynamicParams = false;
export const generateStaticParams = () => POSTS.map(({ slug }) => ({ slug }));
const find = async ({ params }: Props) => { const { slug } = await params; return POSTS.find((p) => p.slug === slug) ?? notFound(); };
export async function generateMetadata(p: Props): Promise<Metadata> { const x = await find(p); return metaOf({ path: `/blog/${x.slug}`, title: x.title, description: x.description }, `/blog/${x.slug}.jpg`, true); }
export default async function Page(p: Props) { const x = await find(p); return <Article p={x} base="/blog" all="All articles" art={`/blog/${x.slug}.webp`} />; }
