import { defineConfig } from 'vite';
import { resolve } from 'node:path';

export default defineConfig({
    server: {
        host: '0.0.0.0',
        proxy: {
            '/api': {
                target: 'http://127.0.0.1:3000',
                changeOrigin: true
            }
        }
    },
    build: {
        rollupOptions: {
            input: {
                index: resolve(process.cwd(), 'index.html'),
                login: resolve(process.cwd(), 'login.html'),
                signup: resolve(process.cwd(), 'signup.html'),
        companySignup: resolve(process.cwd(), 'company-signup.html'),
        companyDashboard: resolve(process.cwd(), 'company-dashboard.html'),
        companyCampaigns: resolve(process.cwd(), 'company-campaigns.html'),
        companyAdvertising: resolve(process.cwd(), 'company-advertising.html'),
                dashboard: resolve(process.cwd(), 'dashboard.html'),
                profile: resolve(process.cwd(), 'profile.html'),
        admin: resolve(process.cwd(), 'admin.html')
            }
        }
    }
});
