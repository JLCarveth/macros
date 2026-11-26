import { Head } from "$fresh/runtime.ts";
import type { PageProps } from "$fresh/server.ts";
import RegisterForm from "../islands/RegisterForm.tsx";

export default function RegisterPage({ url }: PageProps) {
  // ?plan=annual|monthly: the visitor clicked a Pro CTA — send them straight
  // to checkout after signup instead of dropping the intent.
  const planParam = url.searchParams.get("plan");
  const plan = planParam === "annual" || planParam === "monthly"
    ? planParam
    : undefined;

  return (
    <>
      <Head>
        <title>Sign Up - MacroScope</title>
      </Head>

      <div class="min-h-[calc(100vh-8rem)] flex items-center justify-center py-12 px-4 sm:px-6 lg:px-8">
        <div class="max-w-md w-full space-y-8">
          <div>
            <h2 class="mt-6 text-center text-3xl font-extrabold text-gray-900">
              Create your account
            </h2>
            {plan && (
              <p class="mt-2 text-center text-sm text-primary-700">
                Step 1 of 2: create your account, then you'll go to secure
                checkout for Pro ({plan === "annual" ? "$24/year" : "$3.99/month"}).
              </p>
            )}
            <p class="mt-2 text-center text-sm text-gray-600">
              Already have an account?{" "}
              <a href="/login" class="font-medium text-primary-600 hover:text-primary-500">
                Sign in
              </a>
            </p>
          </div>

          <RegisterForm plan={plan} />
        </div>
      </div>
    </>
  );
}
