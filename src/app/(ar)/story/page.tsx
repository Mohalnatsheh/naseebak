import type { Metadata } from "next";
import { StoryForm } from "./story-form";
import { socialMetadata } from "@/lib/seo";
import { absoluteUrl } from "@/lib/site-paths";
import { STORY_PATH } from "@/lib/success-story";

const title = "احكوا لنا قصتكم";
const description = "بدأت حكايتكم من نصيبك؟ شاركونا قصتكم وادخلوا السحب على الجوائز.";
const url = absoluteUrl(STORY_PATH, "JO");

/** One link for every country (it is shared on social media): the phone field carries the country */
export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: url },
  ...socialMetadata({
    title: `${title} | نصيبك`,
    description,
    url,
    image: { url: "/images/pages/story-share.jpg", width: 1200, height: 630, alt: "احكوا لنا قصتكم وادخلوا السحب على الجوائز" },
  }),
};

export default function StoryPage() {
  return <StoryForm />;
}
