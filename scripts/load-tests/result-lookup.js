import http from "k6/http";
import { check, sleep } from "k6";

export const options = {
  stages: [
    { duration: "15s", target: 50 },
    { duration: "30s", target: 200 },
    { duration: "15s", target: 0 },
  ],
  thresholds: {
    http_req_failed: ["rate<0.01"],
    http_req_duration: ["p(95)<200", "p(99)<500"],
  },
};

const BASE_URL = __ENV.RESULTS_SERVICE_URL || "http://localhost:3005";
const CANDIDATE_ID =
  __ENV.CANDIDATE_ID || "00000000-0000-0000-0000-000000000001";

export default function resultLookup() {
  const res = http.get(`${BASE_URL}/api/v1/results/lookup/${CANDIDATE_ID}`);
  check(res, {
    "status is 200 or 404": (r) => r.status === 200 || r.status === 404,
  });
  sleep(0.1);
}
