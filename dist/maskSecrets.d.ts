export declare function makeMasker(secrets: Array<string | undefined>): {
    maskString: (text: string) => string;
    mask: (value: unknown) => unknown;
};
export declare function maskLogger<T extends object>(log: T, secrets: Array<string | undefined>): T;
