import { Injectable, signal, OnDestroy, effect } from '@angular/core';
import { createAppKit } from '@reown/appkit';
import { WagmiAdapter } from '@reown/appkit-adapter-wagmi';
import type { AppKitNetwork } from '@reown/appkit/networks';
import { arbitrum, mainnet as ethereum, base, optimism, polygon, baseSepolia } from '@reown/appkit/networks'; // Добавлены импорты сетей
import { HttpClient } from '@angular/common/http';
import { interval, Subscription, Subject, takeUntil } from 'rxjs';
import {
  baseETH,
  baseUSDC,
  ethereumUSDC,
  ethereumUSDT,
  optimismUSDC,
  optimismUSDT,
  arbitrumUSDC,
  arbitrumUSDT,
  polygonUSDC,
  polygonUSDT,
  pay,
  type PaymentAsset
} from '@reown/appkit-pay';
import { EventsController, ModalController, EventsControllerState, ModalControllerState } from '@reown/appkit-controllers';

type EnvShape = { process?: { env?: Record<string, string | undefined> } };

/**
 * Raw project ID from environment variables.
 * It tries to get the project ID from `process.env.VITE_PROJECT_ID` or `globalThis.VITE_PROJECT_ID`.
 */
const rawProjectId =
  (globalThis as EnvShape).process?.env?.['VITE_PROJECT_ID'] ??
  (globalThis as { [key: string]: unknown })['VITE_PROJECT_ID'];

/**
 * Project ID extracted from `rawProjectId` if it's a non-empty string, otherwise undefined.
 */
const envProjectId = typeof rawProjectId === 'string' ? rawProjectId : undefined;

/**
 * The project ID used for AppKit initialization.
 * Falls back to a default ID if `envProjectId` is not provided or empty.
 */
export const projectId: string =
  envProjectId && envProjectId.trim().length > 0
    ? envProjectId
    : '37ec5e2a4805e0af53039076cf4b876b';

/**
 * Metadata for the AppKit application.
 * Includes name, description, URL, and icons.
 */
export const metadata = {
  name: 'AppKit',
  description: 'AppKit Angular Pay Example',
  url: 'https://reown.com',
  icons: ['https://avatars.githubusercontent.com/u/179229932']
};

/**
 * Supported networks for AppKit.
 * These networks are configured for the wallet adapter.
 */
export const networks = [base, ethereum, optimism, arbitrum, polygon, baseSepolia] as [AppKitNetwork, ...AppKitNetwork[]];

@Injectable({
  providedIn: 'root'
})
/**
 * `AppKitService` provides an interface to the `@reown/appkit` library, handling wallet connections,
 * network interactions, and payment functionalities within an Angular application.
 * It manages the state of wallet connectivity and modal visibility.
 */
export class AppKitService implements OnDestroy {
  /**
   * The Wagmi adapter for AppKit, configured with project ID and networks.
   * @private
   */
  private readonly wagmiAdapter = new WagmiAdapter({
    projectId,
    networks
  });

  /**
   * The main AppKit instance, initialized with adapters, project ID, networks, metadata, and theme settings.
   * @private
   */
  private readonly appKit = createAppKit({
    adapters: [this.wagmiAdapter],
    projectId,
    networks,
    metadata,
    themeMode: 'dark',
    themeVariables: {
      '--w3m-accent': '#000000'
    },
    features: {
      analytics: true
    }
  });

  /**
   * A private signal indicating whether the wallet is currently connected. Its state persists across modal openings.
   * @private
   */
  private readonly _walletConnected = signal<boolean>(false);
  /**
   * Public, read-only access to the wallet connection status.
   */
  readonly walletConnected = this._walletConnected.asReadonly(); // Changed to asReadonly() to match Angular signals best practices

  /**
   * Stores the unsubscribe function for AppKit events.
   * @private
   */
  private eventsSubscription: (() => void) | undefined;
  /**
   * Stores the unsubscribe function for AppKit modal events.
   * @private
   */
  private modalSubscription: (() => void) | undefined;
  /**
   * A timeout ID used to handle modal close events, preventing premature cancellation detection.
   * @private
   */
  private modalCloseTimeout: ReturnType<typeof setTimeout> | null = null;

  /**
   * A signal indicating whether the AppKit modal is currently open.
   */
  readonly isModalOpen = signal(false);

  /**
   * A private signal holding the current ETH to USD exchange rate.
   * @private
   */
  private readonly _ethToUsdRate = signal<number | null>(null);

  /**
   * Public, read-only access to the ETH to USD exchange rate.
   */
  readonly ethToUsdRate = this._ethToUsdRate.asReadonly();

  /**
   * Subject to control the unsubscription of the ETH rate polling interval.
   * @private
   */
  private readonly _stopEthRatePolling = new Subject<void>();

  constructor(private readonly http: HttpClient) {
    // Initialize the wallet connection state from localStorage on startup.
    this.hydrateWalletConnectedFromStorage();
    // Listen for cross-tab storage changes.
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', (e: StorageEvent) => {
        if (!e.key) {
          return;
        }
        if (this.isAppKitStorageKey(e.key)) {
          this.hydrateWalletConnectedFromStorage();
        }
      });
    }
    this.subscribeToAppKitEvents();

    // The effect to start/stop ETH rate polling based on modal open state is removed.
    // Control of ETH rate polling will now be managed by the App component.
  }

  /**
   * Lifecycle hook that unsubscribes from all AppKit events when the service is destroyed.
   * Also stops ETH rate polling.
   */
  ngOnDestroy(): void {
    this.cleanupSubscriptions();
    this.stopFetchingEthRate();
  }

  /**
   * Cleans up all active subscriptions (event and modal) and clears any pending modal close timeouts.
   * @private
   */
  private cleanupSubscriptions(): void {
    if (this.eventsSubscription) {
      this.eventsSubscription(); // Call the unsubscribe function
      this.eventsSubscription = undefined;
    }
    if (this.modalSubscription) {
      this.modalSubscription(); // Call the unsubscribe function
      this.modalSubscription = undefined;
    }
    this.clearModalCloseTimeout(); // Clear any pending timeouts
  }

  /**
   * Subscribes to AppKit's `EventsController` and `ModalController` to update the service's internal state.
   * Handles wallet connection/disconnection events and modal open/close states.
   * @private
   */
  private subscribeToAppKitEvents(): void {
    // Subscribe to AppKit events
    this.eventsSubscription = EventsController.subscribe((state: EventsControllerState) => {
      const reownEvent = state.data as { type?: string; event?: string; properties?: any };
      console.info(`[Reown Event]: ${reownEvent.event}`, reownEvent.properties || reownEvent); // More detailed logging

      if (Boolean((reownEvent as any)?.connected === true)) {
        this._walletConnected.set(true);
      }
      if (
        reownEvent.event === 'DISCONNECT_SUCCESS' ||
        reownEvent.event === 'WALLET_DISCONNECTED' ||
        reownEvent.event === 'SESSION_DISCONNECTED'
      ) {
        this._walletConnected.set(false);
      }
    });

    // Subscribe to AppKit modal events
    this.modalSubscription = ModalController.subscribe((state: ModalControllerState) => {
      console.log('[Reown ModalController state]', state); // More detailed logging

      if (state.open) {
        this.clearModalCloseTimeout();
        this.isModalOpen.set(true); // Set modal open
        if ((state as any)?.connected === true) {
          this._walletConnected.set(true);
        }
        this.hydrateWalletConnectedFromStorage();
        return;
      }
      // Modal is closed
      this.isModalOpen.set(false); // Set modal closed

      if ((state as any)?.connected === false) {
        this._walletConnected.set(false);
      } else {
        this.hydrateWalletConnectedFromStorage();
      }

      // If the modal is closed and a timeout is already set, do nothing (wait for the timeout to trigger)
      if (this.modalCloseTimeout) {
        return;
      }

      // Set a timeout to handle cancellation after modal closure.
      // The App component will react to `isModalOpen.set(false)` via an effect.
      this.modalCloseTimeout = setTimeout(() => {
        this.modalCloseTimeout = null;
      }, 500); // 500ms delay before considering closure as a cancellation
    });
  }

  /**
   * Opens the AppKit modal for wallet connection or other interactions.
   * @returns {Promise<void>}
   */
  async openAppKit(): Promise<void> {
    await this.appKit.open();
  }

  /**
   * Disconnects the wallet from AppKit.
   * Sets `_walletConnected` to `false` after successful disconnection.
   * @returns {Promise<void>}
   */
  async disconnect(): Promise<void> {
    await this.appKit.disconnect('eip155');
    this._walletConnected.set(false); // Set to false on disconnect
  }

  /**
   * Initiates a payment via AppKit.
   * Resolves the payment asset based on the provided network.
   * @param {number} amount - The amount to be paid.
   * @param {string} recipient - The recipient's address.
   * @param {string} network - The network key (e.g., 'baseETH', 'ethereumUSDC').
   * @returns {Promise<{ success: boolean; error?: string } | undefined>} - A promise that resolves with the payment result.
   */
  async pay(amount: number, recipient: string, network: string) {
    const paymentAsset = this.resolvePaymentAsset(network);

    if (!paymentAsset) {
      console.error('AppKitService.pay(): Unsupported network/token combination', { network });
      return { success: false, error: 'Unsupported payment asset' };
    }

    const paymentResult = await pay({
      paymentAsset: paymentAsset,
      recipient,
      amount
    });
    console.log('[Reown Pay Result]:', paymentResult);
    console.log('[Reown Wallet Info after payment]:', await this.appKit.getWalletInfo());
    return paymentResult;
  }

  /**
   * Resolves a `PaymentAsset` object based on the given network key.
   * @private
   * @param {string} networkKey - The key representing the desired network and asset (e.g., 'baseETH', 'ethereumUSDC').
   * @returns {PaymentAsset | null} - The corresponding `PaymentAsset` or `null` if not found.
   */
  private resolvePaymentAsset(networkKey: string): PaymentAsset | null {
    const assetMap: Record<string, PaymentAsset> = {
      baseETH,
      baseUSDC,
      ethereumUSDC,
      ethereumUSDT,
      optimismUSDC,
      optimismUSDT,
      arbitrumUSDC,
      arbitrumUSDT,
      polygonUSDC,
      polygonUSDT
    };

    return assetMap[networkKey] ?? null;
  }

  /**
   * Hydrates the `_walletConnected` signal from `localStorage`.
   * It checks for `@appkit/connection_status` and `@appkit/connected_namespaces` keys.
   * @private
   */
  private hydrateWalletConnectedFromStorage(): void {
    try {
      const status = this.safeGetLocalStorage('@appkit/connection_status');
      if (status === 'connected') {
        this._walletConnected.set(true);
        return;
      }
      if (status === 'disconnected') {
        this._walletConnected.set(false);
        return;
      }
      const namespacesRaw = this.safeGetLocalStorage('@appkit/connected_namespaces');
      if (namespacesRaw) {
        try {
          const parsed = JSON.parse(namespacesRaw);
          const hasAny =
            parsed &&
            ((Array.isArray(parsed) && parsed.length > 0) ||
              (typeof parsed === 'object' && Object.keys(parsed).length > 0));
          this._walletConnected.set(Boolean(hasAny));
          return;
        } catch {
          // Ignore parsing errors, will fall through to false
        }
      }
      this._walletConnected.set(false);
    } catch {
      this._walletConnected.set(false);
    }
  }

  /**
   * Checks if a given `localStorage` key is an AppKit related key.
   * @private
   * @param {string} key - The `localStorage` key to check.
   * @returns {boolean} - `true` if the key starts with '@appkit/', otherwise `false`.
   */
  private isAppKitStorageKey(key: string): boolean {
    return key.startsWith('@appkit/');
  }

  /**
   * Safely retrieves an item from `localStorage`.
   * Handles cases where `window` or `localStorage` might not be available, or if an error occurs during retrieval.
   * @private
   * @param {string} key - The key of the item to retrieve.
   * @returns {string | null} - The retrieved item as a string, or `null` if not found or an error occurred.
   */
  private safeGetLocalStorage(key: string): string | null {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null;
    }
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  /**
   * Clears the `modalCloseTimeout` if it's active.
   * @private
   */
  private clearModalCloseTimeout(): void {
    if (this.modalCloseTimeout) {
      clearTimeout(this.modalCloseTimeout);
      this.modalCloseTimeout = null;
    }
  }

  /**
   * Starts fetching the ETH to USD exchange rate every minute.
   * The polling will stop when `stopFetchingEthRate` is called or the service is destroyed.
   */
  public startFetchingEthRate(): void {
    // Fetch immediately on start
    this.fetchEthToUsdRate();

    // Stop any existing polling before starting a new one
    this._stopEthRatePolling.next();

    // Start polling every minute (60000 ms)
    interval(60000)
      .pipe(takeUntil(this._stopEthRatePolling))
      .subscribe(() => this.fetchEthToUsdRate());
  }

  /**
   * Stops the ETH to USD exchange rate polling.
   */
  public stopFetchingEthRate(): void {
    this._stopEthRatePolling.next();
    this._ethToUsdRate.set(null); // Clear the rate when polling stops
  }

  /**
   * Fetches the current ETH to USD exchange rate from CoinGecko API.
   * Updates the `_ethToUsdRate` signal with the fetched value.
   * @private
   */
  private fetchEthToUsdRate(): void {
    const coingeckoApiUrl = 'https://api.coingecko.com/api/v3/simple/price?ids=ethereum&vs_currencies=usd';
    this.http.get<{ ethereum: { usd: number } }>(coingeckoApiUrl).subscribe({
      next: (response) => {
        if (response?.ethereum?.usd) {
          this._ethToUsdRate.set(response.ethereum.usd);
          console.log('Fetched ETH to USD rate:', response.ethereum.usd);
        } else {
          console.warn('CoinGecko API did not return expected ETH/USD rate.', response);
          this._ethToUsdRate.set(null);
        }
      },
      error: (err) => {
        console.error('Error fetching ETH to USD rate from CoinGecko API:', err);
        this._ethToUsdRate.set(null);
      }
    });
  }
}
