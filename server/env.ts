import dotenv from 'dotenv';

if (process.env.SKIP_SERVER_LISTEN !== '1') {
  dotenv.config();
}
