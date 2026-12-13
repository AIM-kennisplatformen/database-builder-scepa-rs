import { ArrowLeft, LockKeyhole, UserRoundKey } from "lucide-react";
import { apiUrl } from "../utils/api";

export default function NoAccessPage() {
  return (
    <div className="text-primary bg-white rounded mx-auto max-w-xl p-8">
      <div className="flex flex-col items-center text-center">
        <div className="bg-primary/10 rounded-full p-5 w-max">
          <LockKeyhole className="size-7" />
        </div>
        <div className=" mt-4">
          <p className="font-bold">
            You don't seem to have access to this page...
          </p>
          <p className="text-sm text-gray-500">
            Make sure you are logged in or request access from the site
            administrator.
          </p>
          <div className="flex flex-row justify-between mt-8">
            <button
              className="bg-white! text-black! border-primary! hover:bg-gray-200! flex flex-row gap-2 px-3!"
              onClick={() => {
                window.location.replace(apiUrl("/auth/login"));
              }}
            >
              <ArrowLeft />
              Back to ChatEP
            </button>
            <button className="flex flex-row gap-2 px-3!">
              <UserRoundKey />
              Request access
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
