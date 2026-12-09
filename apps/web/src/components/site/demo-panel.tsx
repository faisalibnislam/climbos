import { DemoForm } from "@/app/(site)/demo/demo-form";
import { ProgressBar } from "@/components/progress";

/**
 * The Request a demo form in its panel. The form itself (and where it sends) lives in demo/demo-form.tsx;
 * this only adds the bar along the top while it sends: the submit button marks itself `data-pending`.
 */
export function DemoPanel() {
  return (
    <div className="group/demo relative overflow-hidden rounded-panel border border-line bg-surface p-5 shadow-sm sm:p-6">
      <div className="absolute inset-x-0 top-0 hidden group-has-[[data-pending]]/demo:block">
        <ProgressBar label="Sending your request" />
      </div>
      <DemoForm />
    </div>
  );
}
